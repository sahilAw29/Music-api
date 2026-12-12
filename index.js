const express = require('express'), mongoose = require('mongoose'), compression = require('compression'), cookies = require('cookie-parser');
const bcrypt = require('bcryptjs'), jwt = require('jsonwebtoken'), crypto = require('crypto'), path = require('path'), { OAuth2Client } = require('google-auth-library');
let cfg = {};
try { cfg = require('./config'); } catch {}
const env = (k, d = '') => process?.env?.[k] ?? cfg[k] ?? d;
const PORT = Number(env('PORT', 9399)) || 9399, MONGO_URI = env('MONGO_URI'), JWT_SECRET = env('JWT_SECRET', 'change_me_in_env');
const ADMIN_PASS = env('ADMIN_PASS', 'sexy'), GID = env('GOOGLE_CLIENT_ID'), GSEC = env('GOOGLE_CLIENT_SECRET');
const SMTP_HOST = env('SMTP_HOST'), SMTP_PORT = Number(env('SMTP_PORT', 465)) || 465, SMTP_USER = env('SMTP_USER'), SMTP_PASS = env('SMTP_PASS'), SMTP_FROM = env('SMTP_FROM');
const DEV = env('DEVELOPER', 'heartfailer');
const DEFAULTS = cfg.DEFAULTS || { upstream: env('UPSTREAM_URL', 'https://anniemusicapi.teamgod.online'), defaultRpm: 30, freeDays: 30, freeAudio: 500, freeVideo: 25, freeSearch: 500, maintenance: false, off: [] };
const net = require('net'), tls = require('tls');
const AP = '/' + String(env('ADMIN_PATH', 'nazriya')).replace(/^\/+|\/+$/g, ''); // admin panel path, e.g. /nazriya
const DEFAULT_BRANDS = [
  { name: 'Spotify', logo: '/logos/spotify.svg' }, { name: 'YouTube Music', logo: '/logos/ytmusic.svg' },
  { name: 'Apple Music', logo: '/logos/applemusic.svg' }, { name: 'SoundCloud', logo: '/logos/soundcloud.svg' },
  { name: 'JioSaavn', logo: '/logos/jiosaavn.svg' }, { name: 'Telegram Bots', logo: '/logos/telegram.svg' },
  { name: 'Discord Bots', logo: '/logos/discord.svg' }, { name: 'Instagram', logo: '/logos/instagram.svg' },
  { name: 'Terabox', logo: '/logos/terabox.svg' }
];
const ADMIN_DAYS = +env('ADMIN_DAYS', 30) || 30, BRANDS = (Array.isArray(cfg.BRANDS) ? cfg.BRANDS : DEFAULT_BRANDS).filter(b => b && b.logo);
const V = Date.now().toString(36); // cache-buster: new deploy = browsers fetch fresh css/js

const app = express(); app.set('trust proxy', 1); app.disable('x-powered-by');
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN' }); next(); });
app.use(compression({ filter: (req, res) => !/^\/api\/(audio|video|flac)/.test(req.path) && compression.filter(req, res) }), express.json({ limit: '50kb' }), express.urlencoded({ extended: true, limit: '50kb' }), cookies(), express.static(path.join(__dirname, 'public'), { maxAge: '7d' }));

/* ── MODELS ── */
const S = mongoose.Schema;
const userSchema = new S({ email: { type: String, unique: true }, name: String, hash: String, googleId: String, picture: String, signupIp: { type: String, index: true }, lastIp: String, emailVerified: { type: Boolean, default: false }, createdAt: { type: Date, default: Date.now } });
userSchema.index({ createdAt: -1 });
const User = mongoose.model('User', userSchema);
const otpSchema = new S({ email: { type: String, index: true }, purpose: String, codeHash: String, name: String, hash: String, ip: String, attempts: { type: Number, default: 0 }, createdAt: { type: Date, default: Date.now }, expiresAt: { type: Date, index: { expireAfterSeconds: 0 } } });
const Otp = mongoose.model('Otp', otpSchema);
const keySchema = new S({
  key: { type: String, unique: true }, user: { type: S.Types.ObjectId, index: true }, email: { type: String, index: true }, name: { type: String, default: 'My API key' },
  note: String, allowedEps: [String], allowedIps: [String],
  plan: { type: String, default: 'free', index: true }, createdBy: { type: String, default: 'user' }, custom: { type: Boolean, default: false },
  limits: { audio: Number, video: Number, search: Number }, used: { audio: { type: Number, default: 0 }, video: { type: Number, default: 0 }, search: { type: Number, default: 0 } },
  rpm: Number, expiresAt: Date, active: { type: Boolean, default: true }, createdAt: { type: Date, default: Date.now }
});
keySchema.index({ createdAt: -1 });
keySchema.index({ email: 1, plan: 1 });
const Key = mongoose.model('Key', keySchema);
const logSchema = new S({ key: String, email: String, ep: String, q: String, status: Number, ms: Number, ip: String, t: { type: Date, default: Date.now } });
logSchema.index({ t: 1 }, { expireAfterSeconds: 90 * 86400 }); // logs auto-delete after 90 days
logSchema.index({ t: -1 });
logSchema.index({ ep: 1, t: -1 });
logSchema.index({ status: 1, t: -1 });
const Log = mongoose.model('Log', logSchema);
const Setting = mongoose.model('Setting', new S({ _id: String, upstream: String, upstream2: String, teraboxUpstream: String, igUpstream: String, useBackup: Boolean, defaultRpm: Number, freeDays: Number, freeAudio: Number, freeVideo: Number, freeSearch: Number, maintenance: Boolean, freeOff: Boolean, off: [String], banner: String, blockedIps: [String], googleClientId: String, googleClientSecret: String, smtpHost: String, smtpPort: Number, smtpUser: String, smtpPass: String, smtpFrom: String, requireEmailOtp: Boolean }));

/* ── HELPERS ── */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sign = (p, d = '30d') => jwt.sign(p, JWT_SECRET, { expiresIn: d });
const verify = t => { try { return jwt.verify(t, JWT_SECRET); } catch { return null; } };
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const setCookie = (req, res, n, v, days = 30) => res.cookie(n, v, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: days * 864e5 });
const newKey = () => 'ak_' + crypto.randomBytes(18).toString('hex');
const KEY_RE = /^[A-Za-z0-9_-]{6,64}$/, KEY_ERR = 'Custom key must be 6–64 characters: letters, numbers, _ or -';
const isDup = e => e && e.code === 11000;
const getIp = req => { const h = req.get('cf-connecting-ip') || (req.get('x-forwarded-for') || '').split(',')[0] || req.get('x-real-ip') || req.ip || req.socket?.remoteAddress || ''; return String(h).trim().replace(/^::ffff:/, '') || '0.0.0.0'; };
const isLocalIp = (req, ip) => !req.get('cf-connecting-ip') && (ip === '127.0.0.1' || ip === '::1');
const limiter = (max, ms) => { const m = new Map(); setInterval(() => m.clear(), ms).unref(); return (req, res, next) => { const ip = getIp(req), c = (m.get(ip) || 0) + 1; m.set(ip, c); c > max ? res.status(429).json({ error: 'Too many attempts. Wait a minute.' }) : next(); }; };
const me = async req => { const p = verify(req.cookies.tk); return p ? User.findById(p.id).select('-hash').lean() : null; };
const isAdmin = req => verify(req.cookies.ak)?.admin === true;
let cache = null, at = 0;
const getSet = async () => { if (cache && Date.now() - at < 60000) return cache; const d = { ...DEFAULTS, ...((await Setting.findById('main').lean()) || {}) }; d.off = d.off || []; d.blockedIps = d.blockedIps || []; d.freeOff = !!d.freeOff; cache = d; at = Date.now(); return cache; };
const isSmtpConfigured = s => !!(String(s.smtpHost || SMTP_HOST || '').trim() && String(s.smtpUser || SMTP_USER || '').trim() && (s.smtpPass || SMTP_PASS));
const isOtpRequired = s => (typeof s.requireEmailOtp === 'boolean' ? s.requireEmailOtp : isSmtpConfigured(s));
const settingsView = s => ({ ...s, smtpPass: '', googleClientSecret: '', smtpConfigured: isSmtpConfigured(s), googleSecretConfigured: !!(s.googleClientSecret || GSEC), requireEmailOtp: isOtpRequired(s) });
let buf = []; const flush = () => { if (!buf.length) return; const b = buf; buf = []; Log.insertMany(b, { ordered: false }).catch(() => { }); };
setInterval(flush, 3000).unref(); const log = e => { buf.push(e); if (buf.length > 200) flush(); };
const isUserFree = k => k.plan === 'free' && k.createdBy !== 'admin'; // keys users made themselves after login
const FREE_OFF = () => `Our API service is currently disabled. Please contact @${DEV} to purchase a Paid API subscription and activate your access.`;
const num = v => Number.isFinite(parseFloat(v)) ? parseFloat(v) : 0; // 0 or negative = unlimited
const lim = (v, d) => v === '' || v == null ? d : num(v);
const keyCounts = async () => { const r = await Key.aggregate([{ $group: { _id: { $cond: [{ $eq: ['$plan', 'free'] }, 'free', { $cond: [{ $eq: ['$createdBy', 'admin'] }, 'admin', 'other'] }] }, n: { $sum: 1 } } }]); const o = { free: 0, admin: 0, other: 0 }; r.forEach(x => o[x._id] = x.n); o.all = o.free + o.admin + o.other; return o; };

/* ── PAGE SHELL ── */
const ICON = `<svg class="logo" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="9" width="3" height="6" rx="1.5"/><rect x="8" y="5" width="3" height="14" rx="1.5"/><rect x="13" y="2" width="3" height="20" rx="1.5"/><rect x="18" y="7" width="3" height="10" rx="1.5"/></svg>`;
const FAV = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#9167f6"><rect x="3" y="9" width="3" height="6" rx="1.5"/><rect x="8" y="5" width="3" height="14" rx="1.5"/><rect x="13" y="2" width="3" height="20" rx="1.5"/><rect x="18" y="7" width="3" height="10" rx="1.5"/></svg>`);
const FOOT = `<footer class="t-footer"><div class="wrap"><div class="t-footer-grid">
<div><h4>Endpoints</h4><ul><li><a href="/docs#search">Search API</a></li><li><a href="/docs#audio">Audio Streaming</a></li><li><a href="/docs#video">Video Streaming</a></li><li><a href="/redocs#flac">Lossless FLAC</a></li><li><a href="/redocs#trending">Trending &amp; Suggest</a></li></ul></div>
<div><h4>Platform</h4><ul><li><a href="/">Home</a></li><li><a href="/docs">API Docs</a></li><li><a href="/redocs">All Endpoints</a></li><li><a href="/pricing">Paid API &amp; Pricing</a></li><li><a href="/dashboard">Dashboard</a></li><li><a href="/openapi.json">OpenAPI Spec</a></li></ul></div>
<div class="t-footer-cta"><h4>Get Unlimited Paid API<br>— Contact Developer</h4><div class="t-footer-box"><span>GET /api/audio?q=aarzu</span><a href="/docs">DOCS →</a></div><div class="t-socials"><span>Telegram: <a href="https://t.me/${esc(DEV)}">@${esc(DEV)}</a></span><a class="t-soc-btn" href="https://t.me/${esc(DEV)}" aria-label="Telegram">TG</a><a class="t-soc-btn" href="/docs" aria-label="API Docs">API</a><a class="t-soc-btn" href="/dashboard" aria-label="Dashboard">KEY</a></div></div>
</div><div class="t-footer-bot"><span>Built by <a href="https://t.me/${esc(DEV)}">@${esc(DEV)}</a></span><span>Paid API ke liye contact karo: <a href="https://t.me/${esc(DEV)}">@${esc(DEV)}</a></span></div></div></footer>`;
const page = (title, body, { user, script = '', src = [], head = '', nav = true, attr = '', active = '' } = {}) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#151515"><title>${esc(title)}</title>
<link rel="icon" href="${FAV}"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@300;400;600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet"><link rel="stylesheet" href="/style.css?v=${V}">${head}</head><body${attr}>
${nav ? `<header class="topnav"><div class="topnav-in"><a class="brand" href="/"><span class="brand-sq"></span>Nazriya API</a><div class="nav-links"><a href="/" class="${active === 'home' ? 'active' : ''}">Home</a><a href="/docs" class="${active === 'docs' ? 'active' : ''}">Docs</a><a href="/redocs" class="${active === 'redocs' ? 'active' : ''}">Redocs</a><a href="/pricing" class="${active === 'pricing' ? 'active' : ''}">Pricing</a>${user ? `<a href="/dashboard" class="${active === 'dash' ? 'active' : ''}">Dashboard</a>` : ''}</div><div class="nav-cta">${user ? `<a class="btn-nav" href="/dashboard">Dashboard</a><a class="small mu" href="/logout">Log out</a>` : `<a class="btn-nav" href="/login">Sign in</a>`}<button class="menu-btn" id="menu-toggle" type="button" aria-label="Toggle menu" aria-expanded="false"><svg viewBox="0 0 24 24"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg></button></div></div><div class="mob-drawer" id="mob-drawer"><a href="/">Home</a><a href="/docs">Docs</a><a href="/redocs">Redocs</a><a href="/pricing">Pricing</a>${user ? '<a href="/dashboard">Dashboard</a><a href="/logout">Log out</a>' : '<a href="/login">Sign in / Get API key</a>'}</div></header>` : ''}
<main>${body}</main>${nav ? FOOT : ''}<script src="/app.js?v=${V}"></script>${src.map(s => `<script src="${s}"></script>`).join('')}${script ? `<script>${script}</script>` : ''}</body></html>`;

/* ── KEY-PROTECTED API ── */
const { EP, open, send, slice, cached, cancel, cacheStats, clearCache, handleCustom } = require('./proxy');
const hits = new Map(); setInterval(() => hits.clear(), 60000).unref();
// a played song/video: its seek (Range) requests in the next 30 min are free (no quota, no req/min)
const paid = new Map(); setInterval(() => { const n = Date.now(); for (const [k, v] of paid) if (v < n) paid.delete(k); }, 60000).unref();
const kc = new Map(); setInterval(() => { const n = Date.now(); for (const [k, v] of kc) if (v.exp < n) kc.delete(k); }, 60000).unref();
const getKey = async k => { const c = kc.get(k); if (c && c.exp > Date.now()) return c.d; const d = await Key.findOne({ key: k }).lean(); if (d) kc.set(k, { d, exp: Date.now() + 60000 }); return d; };
// CORS: lets websites/web apps call the API straight from the browser
// read only the params this endpoint allows, cleaned. Returns { o, qs, q } (q = short text for logs)
const readParams = (def, query) => {
  const o = {};
  for (const p of def.params) {
    let v = String(query[p] ?? '').trim(); if (!v) continue;
    if (p === 'n') { const n = parseInt(v, 10); if (!Number.isFinite(n)) continue; v = String(Math.min(100, Math.max(1, n))); }
    else if (p === 'hl') { if (!/^[A-Za-z-]{2,10}$/.test(v)) continue; }
    else if (p === 'url' || p === 'terabox') { v = v.slice(0, 800); }
    else v = v.slice(0, 200);
    o[p] = v;
  }
  if (!o.url && o.terabox) o.url = o.terabox;
  const keys = Object.keys(o), qs = new URLSearchParams(o).toString();
  return { o, qs, q: keys.length === 1 && o.q ? o.q : keys.map(k => k + '=' + o[k]).join('&') };
};
const EP_LIST = Object.keys(EP).join(', ');
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'x-api-key, range, content-type', 'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length, Retry-After' };
app.options('/api/:ep', (req, res) => res.set({ ...CORS, 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Max-Age': '86400' }).sendStatus(204));
app.get('/api/:ep', async (req, res) => {
  res.set(CORS);
  const ep = req.params.ep, t0 = Date.now(), ip = getIp(req), k = String(req.query.key || req.get('x-api-key') || '').trim(); let kd = null, q = '';
  const done = (status, body, hdr) => { log({ key: k.slice(0, 12), email: kd?.email, ep, q, status, ms: Date.now() - t0, ip }); if (hdr) res.set(hdr); return res.status(status).json({ success: false, ...body }); };
  try {
    if (!Object.hasOwn(EP, ep)) return done(404, { error: `Unknown endpoint. Use: ${EP_LIST}.` });
    const def = EP[ep], P = readParams(def, req.query); q = P.q;
    const s = await getSet();
    if (s.maintenance || s.off.includes(ep)) return done(503, { error: 'Endpoint temporarily disabled.' });
    if (s.blockedIps?.includes(ip)) return done(403, { error: 'Access denied.' });
    if (!k) return done(401, { error: `API key missing. Pass ?key=YOUR_KEY or x-api-key header. Contact @${DEV} for key.` });
    kd = await getKey(k);
    if (!kd) return done(401, { error: `Invalid API key. Contact @${DEV} for key.` });
    if (s.freeOff && isUserFree(kd)) return done(403, { status: 'API_DISABLED', error: FREE_OFF() });
    if (!kd.active) return done(403, { error: `API key disabled. Contact @${DEV}.` });
    if (kd.expiresAt && new Date(kd.expiresAt) < new Date()) return done(403, { error: `API key expired. Contact @${DEV} for renewal.` });
    if (kd.allowedEps?.length && !kd.allowedEps.includes(ep)) return done(403, { error: `Endpoint /api/${ep} is not enabled for this API key.` });
    if (kd.allowedIps?.length && !kd.allowedIps.includes(ip)) return done(403, { error: 'This IP address is not allowed for this API key.' });
    if (ep === 'terabox' && !P.o.url) return done(400, { error: 'Missing url or terabox parameter.' });
    if (def.need && !P.o[def.need]) return done(400, { error: `Missing ${def.need} parameter.` });
    const LIMIT = `Our API request limit has been reached. To get access to the paid API, please contact @${DEV}`;
    const range = req.get('range'), pk = k + '|' + ep + '|' + P.qs, free = !!range && (paid.get(pk) || 0) > Date.now(); // seek on an already-counted song/video
    if (!free) {
      const rpm = kd.rpm || s.defaultRpm, c = (hits.get(k) || 0) + 1; hits.set(k, c);
      if (c > rpm) return done(429, { error: `Rate limit reached (${rpm} requests/minute). Please wait a minute and try again. For a higher limit contact @${DEV}` }, { 'Retry-After': '60' });
    }
    const base = s.useBackup && s.upstream2 ? s.upstream2 : s.upstream, alt = s.useBackup ? s.upstream : s.upstream2, ck = base + '|' + ep + '|' + P.qs;
    const B = def.bucket, f = 'used.' + B, refund = () => { paid.delete(pk); if (!free) { if (kd.used) kd.used[B] = Math.max(0, (kd.used[B] || 1) - 1); Key.updateOne({ _id: kd._id }, { $inc: { [f]: -1 } }).catch(() => { }); } };
    const takeQuota = async () => {
      if (free) return true;
      const limVal = kd.limits?.[B] ?? 0, curUsed = kd.used?.[B] || 0;
      if (limVal <= 0 || curUsed + 5 < limVal) {
        if (!kd.used) kd.used = { audio: 0, video: 0, search: 0 };
        kd.used[B] = curUsed + 1;
        Key.updateOne({ _id: kd._id }, { $inc: { [f]: 1 } }).catch(() => { });
        return true;
      }
      const ok = await Key.findOneAndUpdate({ _id: kd._id, $expr: { $or: [{ $lte: [{ $ifNull: ['$limits.' + B, 0] }, 0] }, { $lt: [{ $ifNull: ['$' + f, 0] }, '$limits.' + B] }] } }, { $inc: { [f]: 1 } }, { projection: { _id: 1 } });
      if (ok && kd.used) kd.used[B] = curUsed + 1;
      return !!ok;
    };

    // Fast-path RAM cache hit (JSON endpoints + cached audio/video/flac streams)
    const hit = cached(ck);
    if (hit) {
      if (!(await takeQuota())) return done(429, { error: LIMIT });
      if (!free) paid.set(pk, Date.now() + 30 * 60000);
      const st = slice(hit, range, res);
      log({ key: k.slice(0, 12), email: kd.email, ep, q, status: st, ms: Date.now() - t0, ip });
      return;
    }

    if (def.custom) {
      if (!(await takeQuota())) return done(429, { error: LIMIT });
      let status;
      try { status = await handleCustom(ep, P.o, s, ck, res, req); } catch { refund(); return done(502, { error: 'Downloader error, try again.' }); }
      if (status >= 400) refund();
      log({ key: k.slice(0, 12), email: kd.email, ep, q, status, ms: Date.now() - t0, ip });
      return;
    }

    // Start upstream fetch + quota check together; fail over to backup upstream if primary fails
    const ac = new AbortController();
    const up = open(base, ep, P.qs, range, ac).then(r => ((!r || r.status >= 500) && alt && alt !== base) ? (cancel(r), open(alt, ep, P.qs, range, ac)) : r).catch(() => (alt && alt !== base) ? open(alt, ep, P.qs, range, ac).catch(() => null) : null);
    if (!(await takeQuota())) { ac.abort(); up.then(cancel); return done(429, { error: LIMIT }); }
    if (!free) paid.set(pk, Date.now() + 30 * 60000);
    const r = await up;
    if (!r) { refund(); return done(502, { error: 'Upstream error, try again.' }); }
    if (r.status >= 400) refund();
    let status; try { status = await send(r, req, res, ck, ac); } catch { refund(); if (!res.headersSent) return done(502, { error: 'Upstream error, try again.' }); return res.destroy(); }
    log({ key: k.slice(0, 12), email: kd.email, ep, q, status, ms: Date.now() - t0, ip });
  } catch (e) { console.error(e); if (!res.headersSent) done(500, { error: 'Server error, try again.' }); else res.destroy(); }
});
app.get('/health', (req, res) => res.json({ ok: true, db: mongoose.connection.readyState === 1, uptime: Math.round(process.uptime()) }));
// Terabox direct aliases: /download?terabox=LINK&key=KEY, /info?terabox=LINK&key=KEY, /zip?terabox=LINK&key=KEY
app.get(['/download', '/info', '/zip'], (req, res) => {
  const mode = req.path === '/download' ? 'stream=1' : req.path === '/info' ? 'info=1' : 'zip=1';
  const qs = new URLSearchParams(req.query);
  const [mk, mv] = mode.split('=');
  if (!qs.has(mk)) qs.set(mk, mv);
  res.redirect(307, '/api/terabox?' + qs.toString());
});

/* ── USER AUTH + OTP + 1-IP LOCK + GOOGLE + KEYS ── */
const slow = limiter(14, 60000), loginOk = (req, res, u) => { setCookie(req, res, 'tk', sign({ id: u._id })); res.json({ ok: true }); };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const hashCode = (email, code) => crypto.createHash('sha256').update(email + '|' + code + '|' + JWT_SECRET).digest('hex');
const sendOtpMail = async (s, to, code, purpose) => {
  const host = (s.smtpHost || SMTP_HOST || '').trim(), port = Number(s.smtpPort || SMTP_PORT || 465);
  const user = (s.smtpUser || SMTP_USER || '').trim(), pass = s.smtpPass || SMTP_PASS || '', from = (s.smtpFrom || SMTP_FROM || user).trim();
  if (!host || !user || !pass) return { sent: false, reason: 'unconfigured' };
  const label = purpose === 'register' ? 'Sign-Up Verification' : 'Login Verification';
  const body = `Your Nazriya Music API ${label} code is: ${code}\r\n\r\nValid for 10 minutes. Do not share this code with anyone.`;
  const msg = [`From: "Nazriya API" <${from}>`, `To: <${to}>`, `Subject: ${code} — Nazriya API ${label} Code`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', body, ''].join('\r\n');
  return new Promise(resolve => {
    let sock = port === 465 ? tls.connect(port, host, { servername: host }) : net.connect(port, host);
    let buf = '', step = 0, done = false;
    const fin = (ok, err) => { if (done) return; done = true; try { sock.destroy(); } catch { } resolve({ sent: ok, reason: err }); };
    sock.setTimeout(12000, () => fin(false, 'timeout'));
    sock.on('error', e => fin(false, e.message));
    const send = line => sock.write(line + '\r\n');
    const onData = chunk => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\r\n'); buf = lines.pop() || '';
      for (const ln of lines) {
        if (/^\d{3}-/.test(ln)) continue;
        const c = parseInt(ln.slice(0, 3), 10);
        if (!c || c >= 400) return fin(false, ln);
        if (step === 0) { step = 1; send('EHLO nazriya.local'); }
        else if (step === 1 && port !== 465) { step = 10; send('STARTTLS'); }
        else if (step === 10) {
          sock.off('data', onData);
          sock = tls.connect({ socket: sock, servername: host }, () => { step = 2; sock.on('data', onData); send('EHLO nazriya.local'); });
          sock.on('error', e => fin(false, e.message));
          return;
        }
        else if (step === 1 || step === 2) { step = 3; send('AUTH LOGIN'); }
        else if (step === 3) { step = 4; send(Buffer.from(user).toString('base64')); }
        else if (step === 4) { step = 5; send(Buffer.from(pass).toString('base64')); }
        else if (step === 5) { step = 6; send(`MAIL FROM:<${from}>`); }
        else if (step === 6) { step = 7; send(`RCPT TO:<${to}>`); }
        else if (step === 7) { step = 8; send('DATA'); }
        else if (step === 8) { step = 9; sock.write(msg.replace(/\r\n\./g, '\r\n..') + '\r\n.\r\n'); }
        else if (step === 9) { send('QUIT'); return fin(true); }
      }
    };
    sock.on('data', onData);
  });
};
const issueOtp = async (req, res, { email, purpose, name, hash, ip }) => {
  const s = await getSet(), code = String(crypto.randomInt(100000, 1000000));
  await Otp.deleteMany({ email, purpose });
  await Otp.create({ email, purpose, codeHash: hashCode(email, code), name, hash, ip, expiresAt: new Date(Date.now() + 10 * 60000) });
  const mail = await sendOtpMail(s, email, code, purpose);
  if (mail.sent) return res.json({ ok: false, needVerify: true, purpose, email, msg: 'Verification code sent to your email.' });
  if (mail.reason === 'unconfigured' && isLocalIp(req, ip)) return res.json({ ok: false, needVerify: true, purpose, email, devCode: code, msg: `SMTP not configured — local test code: ${code}` });
  await Otp.deleteMany({ email, purpose });
  return res.status(503).json({ error: `Email verification SMTP not configured yet. Admin: set SMTP settings in ${AP} > Settings.` });
};
app.post('/auth/register', slow, async (req, res) => {
  const ip = getIp(req), { name, password } = req.body, email = String(req.body.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || !password || password.length < 6) return res.status(400).json({ error: 'Enter a valid email and a password of 6+ characters.' });
  if (await User.exists({ email })) return res.status(409).json({ error: 'Email already registered. Log in instead.' });
  if (await User.exists({ signupIp: ip })) return res.status(403).json({ error: `Only 1 account allowed per IP address. Log in to your existing account or contact @${DEV}.` });
  const cleanName = String(name || '').trim().slice(0, 40) || email.split('@')[0], pwHash = await bcrypt.hash(password, 10), s = await getSet();
  if (isOtpRequired(s)) return issueOtp(req, res, { email, purpose: 'register', name: cleanName, hash: pwHash, ip });
  const u = await User.create({ name: cleanName, email, hash: pwHash, signupIp: ip, lastIp: ip, emailVerified: false });
  return loginOk(req, res, u);
});
app.post('/auth/login', slow, async (req, res) => {
  const ip = getIp(req), email = String(req.body.email || '').trim().toLowerCase();
  const u = await User.findOne({ email });
  if (!u?.hash || !(await bcrypt.compare(req.body.password || '', u.hash))) return res.status(401).json({ error: 'Wrong email or password.' });
  const s = await getSet();
  if (isOtpRequired(s)) return issueOtp(req, res, { email, purpose: 'login', ip });
  await User.updateOne({ _id: u._id }, { lastIp: ip });
  return loginOk(req, res, u);
});
app.post('/auth/verify-code', slow, async (req, res) => {
  const ip = getIp(req), email = String(req.body.email || '').trim().toLowerCase(), code = String(req.body.code || '').replace(/\D/g, ''), purpose = req.body.purpose === 'register' ? 'register' : 'login';
  if (!EMAIL_RE.test(email) || code.length !== 6) return res.status(400).json({ error: 'Enter the 6-digit verification code.' });
  const doc = await Otp.findOne({ email, purpose }).sort({ createdAt: -1 });
  if (!doc || doc.expiresAt < new Date()) return res.status(400).json({ error: 'Verification code expired. Request a new code.' });
  if (doc.attempts >= 5) return res.status(429).json({ error: 'Too many wrong codes. Request a new code.' });
  if (doc.codeHash !== hashCode(email, code)) { await Otp.updateOne({ _id: doc._id }, { $inc: { attempts: 1 } }); return res.status(401).json({ error: 'Invalid verification code.' }); }
  if (purpose === 'register') {
    if (await User.exists({ email })) return res.status(409).json({ error: 'Email already registered. Log in instead.' });
    if (await User.exists({ signupIp: ip })) return res.status(403).json({ error: `Only 1 account allowed per IP address. Log in to your existing account or contact @${DEV}.` });
    const u = await User.create({ name: doc.name, email, hash: doc.hash, signupIp: ip, lastIp: ip, emailVerified: true });
    await Otp.deleteMany({ email });
    return loginOk(req, res, u);
  }
  const u = await User.findOneAndUpdate({ email }, { lastIp: ip, emailVerified: true }, { new: true });
  if (!u) return res.status(404).json({ error: 'Account not found.' });
  await Otp.deleteMany({ email });
  return loginOk(req, res, u);
});
app.post('/auth/resend-code', slow, async (req, res) => {
  const ip = getIp(req), email = String(req.body.email || '').trim().toLowerCase(), purpose = req.body.purpose === 'register' ? 'register' : 'login';
  const cur = await Otp.findOne({ email, purpose }).sort({ createdAt: -1 });
  if (!cur) return res.status(400).json({ error: 'Session expired. Submit the form again.' });
  if (Date.now() - new Date(cur.createdAt).getTime() < 25000) return res.status(429).json({ error: 'Wait 25 seconds before requesting another code.' });
  await issueOtp(req, res, { email, purpose, name: cur.name, hash: cur.hash, ip });
});
app.post('/auth/google', slow, async (req, res) => {
  const s = await getSet(), gid = (s.googleClientId || GID || '').trim();
  if (!gid) return res.status(400).json({ error: `Google Sign-Up not configured yet. Admin: add Google Client ID in ${AP} > Settings.` });
  try {
    const ip = getIp(req), p = (await new OAuth2Client(gid).verifyIdToken({ idToken: req.body.credential, audience: gid })).getPayload(), email = p.email.toLowerCase();
    let u = await User.findOne({ email });
    if (!u) {
      if (await User.exists({ signupIp: ip })) return res.status(403).json({ error: `Only 1 account allowed per IP address. Log in to your existing account or contact @${DEV}.` });
      u = await User.create({ email, name: p.name, googleId: p.sub, picture: p.picture, signupIp: ip, lastIp: ip, emailVerified: true });
    } else {
      u.googleId = u.googleId || p.sub; u.picture = p.picture || u.picture; u.lastIp = ip; u.emailVerified = true; await u.save();
    }
    loginOk(req, res, u);
  } catch { res.status(401).json({ error: 'Google sign-in failed.' }); }
});
const baseOrigin = req => `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`;
app.get('/auth/google/start', wrap(async (req, res) => {
  const s = await getSet(), gid = (s.googleClientId || GID || '').trim();
  if (!gid) return res.redirect('/login?err=' + encodeURIComponent('Google Sign-Up is not configured yet.'));
  const st = sign({ gstate: crypto.randomBytes(10).toString('hex') }, '10m');
  setCookie(req, res, 'gst', st, 1);
  const redir = baseOrigin(req) + '/auth/google/callback';
  const u = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: gid, redirect_uri: redir, response_type: 'code', scope: 'openid email profile', state: st, prompt: 'select_account' });
  res.redirect(u);
}));
app.get('/auth/google/callback', wrap(async (req, res) => {
  const s = await getSet(), gid = (s.googleClientId || GID || '').trim(), gsec = (s.googleClientSecret || GSEC || '').trim();
  const code = String(req.query.code || ''), st = String(req.query.state || '');
  if (!gid || !gsec || !code || !st || st !== req.cookies.gst || !verify(st)?.gstate) return res.redirect('/login?err=' + encodeURIComponent('Google authentication failed or expired.'));
  res.clearCookie('gst');
  try {
    const tr = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: gid, client_secret: gsec, redirect_uri: baseOrigin(req) + '/auth/google/callback', grant_type: 'authorization_code' }) });
    const tj = await tr.json(); if (!tj.access_token) throw new Error('token');
    const ur = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: 'Bearer ' + tj.access_token } });
    const p = await ur.json(); if (!p.email) throw new Error('email');
    const ip = getIp(req), email = p.email.toLowerCase();
    let u = await User.findOne({ email });
    if (!u) {
      if (await User.exists({ signupIp: ip })) return res.redirect('/login?err=' + encodeURIComponent(`Only 1 account allowed per IP address. Log in to your existing account or contact @${DEV}.`));
      u = await User.create({ email, name: p.name || email.split('@')[0], googleId: p.sub, picture: p.picture, signupIp: ip, lastIp: ip, emailVerified: true });
    } else {
      u.googleId = u.googleId || p.sub; u.picture = p.picture || u.picture; u.lastIp = ip; u.emailVerified = true; await u.save();
    }
    setCookie(req, res, 'tk', sign({ id: u._id }));
    res.redirect('/dashboard');
  } catch { res.redirect('/login?err=' + encodeURIComponent('Google sign-in failed.')); }
}));
app.get('/logout', (req, res) => { res.clearCookie('tk'); res.redirect('/'); });
app.post('/keys/create', async (req, res) => {
  const u = await me(req); if (!u) return res.status(401).json({ error: 'Log in first.' });
  const s = await getSet(); if (s.freeOff) return res.status(403).json({ status: 'API_DISABLED', error: FREE_OFF() });
  if (await Key.exists({ $or: [{ user: u._id }, { email: u.email }], plan: 'free' })) return res.status(409).json({ error: 'You already have a free key.' });
  await Key.create({ key: newKey(), name: String(req.body.name || '').trim().slice(0, 40) || 'My API key', user: u._id, email: u.email, plan: 'free', limits: { audio: s.freeAudio, video: s.freeVideo, search: s.freeSearch }, rpm: s.defaultRpm, expiresAt: new Date(Date.now() + s.freeDays * 864e5) });
  res.json({ ok: true });
});
app.post('/keys/:id/rename', async (req, res) => {
  const u = await me(req); if (!u) return res.status(401).json({ error: 'Log in first.' });
  const name = String(req.body.name || '').trim().slice(0, 40); if (!name) return res.status(400).json({ error: 'Name cannot be empty.' });
  await Key.updateOne({ _id: req.params.id, $or: [{ user: u._id }, { email: u.email }] }, { name }); res.json({ ok: true });
});

/* ── ADMIN  (default: /nazriya) ── */
const inp = (id, l, t = 'number', ph = '') => `<div class="f"><label for="${id}">${l}</label><input id="${id}" type="${t}"${ph ? ` placeholder="${ph}"` : ''}></div>`;
const tog = (id, l) => `<label class="tg"><input id="${id}" type="checkbox"><i></i>${l}</label>`;
const ADMIN_LOGIN = page('Admin · Nazriya API', `<div class="lock"><div class="glass card"><div class="brand big">${ICON}Nazriya</div><h2>Control panel</h2><p class="mu">Enter the admin password. You stay signed in for ${ADMIN_DAYS} days, so next time ${esc(AP)} opens straight to the panel.</p>
<form id="alogin"><label for="pw">Password</label><div class="row"><input id="pw" type="password" placeholder="Enter admin password" autocomplete="current-password" autofocus required><button class="btn g s" id="pw-tog" type="button" aria-label="Show password">Show</button></div><div class="msg" id="msg" role="alert"></div><button class="btn w" id="go" type="submit">Open panel</button></form></div></div>`,
  { nav: false, script: `const $=i=>document.getElementById(i);$('pw-tog').onclick=()=>{const on=$('pw').type==='password';$('pw').type=on?'text':'password';$('pw-tog').textContent=on?'Hide':'Show';$('pw').focus()};const go=async e=>{if(e)e.preventDefault();const v=$('pw').value;if(!v){$('msg').textContent='Enter admin password.';$('pw').focus();return}$('go').disabled=true;$('msg').textContent='';const r=await fetch(${JSON.stringify(AP + '/login')},{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:v})}).catch(()=>null);$('go').disabled=false;if(r&&r.ok)return location.reload();let err='Wrong password.';if(r&&r.status===429)err='Too many tries. Wait a minute.';else if(r){try{const j=await r.json();if(j.error)err=j.error}catch{}}$('msg').textContent=err;$('pw').focus();$('pw').select()};$('alogin').onsubmit=go;` });
const ADMIN_PANEL = () => page('Admin · Nazriya API', `<div class="wrap admin">
<header class="ahead"><a class="brand" href="/"><span class="brand-sq"></span>Nazriya</a><div class="seg" role="tablist"><button data-tab="overview">Overview</button><button data-tab="keys">API keys</button><button data-tab="users">Users</button><button data-tab="logs">Live logs</button><button data-tab="test">Playground</button><button data-tab="settings">Settings</button><button data-tab="db">Database</button></div><a class="btn g s" href="${AP}/logout">Log out</a></header>

<section class="tab" id="t-overview" hidden>
<div class="glass card" id="sysbar"></div>
<div class="glass card" id="sw"></div><div class="stats" id="cards"></div>
<div class="glass card"><h3>Requests, last 24 hours</h3><div class="chart"><canvas id="ch"></canvas></div></div>
<div class="grid g2"><div class="glass card sc"><h3>Endpoints</h3><table><thead><tr><th>Name</th><th>Hits</th><th>Errors</th><th>Avg</th><th></th></tr></thead><tbody id="eps"></tbody></table><div class="codes" id="codes"></div></div>
<div class="glass card sc"><h3>Recent requests</h3><table><tbody id="recent"></tbody></table></div></div>
<div class="grid g2"><div class="glass card sc"><h3>Top active keys</h3><table><thead><tr><th>Key</th><th>Email</th><th>Audio</th><th>Video</th><th>Search</th></tr></thead><tbody id="topkeys"></tbody></table></div>
<div class="glass card sc"><h3>Top searched queries</h3><table><thead><tr><th>Query</th><th>Endpoint</th><th>Hits</th><th>Avg</th></tr></thead><tbody id="topqueries"></tbody></table></div></div></section>

<section class="tab" id="t-keys" hidden>
<div class="glass card"><div class="row wrapr"><div class="grow"><h3>API management</h3><p class="mu">Free keys use the free-plan limits from Settings. Admin keys get your own limits and can use a custom key string. FLAC uses the Audio limit; suggest, artist and trending use the Search limit.</p></div>
<button class="btn ok" data-new="free">+ Free key</button><button class="btn v" data-new="admin">+ Admin key</button></div>
<div id="nk-box" hidden><div class="row nk-top"><span class="pill" id="nk-mode"></span><div class="row wrapr"><span class="mu small">Presets:</span><button class="btn g s" type="button" data-preset="free">Free</button><button class="btn g s" type="button" data-preset="starter">Starter 1K</button><button class="btn g s" type="button" data-preset="pro">Pro 10K</button><button class="btn g s" type="button" data-preset="vip">VIP ∞</button></div><span class="mu small">Limit 0 = unlimited · Days empty = never expires</span></div>
<div class="fgrid">${inp('nk-name', 'Key name', 'text')}${inp('nk-email', 'User email (optional)', 'email', 'user@mail.com')}${inp('nk-note', 'Buyer / Client note (optional)', 'text', '@telegram · Paid plan')}
<div class="f span2"><label for="nk-custom">Custom key (optional)</label><div class="row"><input id="nk-custom" type="text" placeholder="e.g. nazriya_vip_2026 — empty = random" autocomplete="off" spellcheck="false"><button class="btn g s" id="nk-rand" type="button">Random</button></div></div>
${inp('nk-a', 'Audio limit')}${inp('nk-v', 'Video limit')}${inp('nk-s', 'Search limit')}${inp('nk-rpm', 'Requests / min')}${inp('nk-d', 'Valid days')}<div class="f" id="nk-planw"><label for="nk-plan">Plan</label><select id="nk-plan"><option>paid</option><option>free</option></select></div>
${inp('nk-eps', 'Allowed endpoints (empty = all)', 'text', 'search,audio,video,flac')}${inp('nk-ips', 'Allowed IPs (empty = any)', 'text', '1.2.3.4, 5.6.7.8')}</div>
<div class="row"><button class="btn" id="nk">Create key</button><button class="btn g" id="nk-x">Cancel</button><span class="msg" id="nk-msg"></span></div>
<div class="made" id="nk-out" hidden><span class="mu small">New key created, copy it now:</span><div class="keybox"><code id="nk-key"></code><button class="btn s" id="nk-cp">Copy</button></div></div></div></div>
<div class="row wrapr kbar"><div class="seg" id="kf"><button class="on" data-kf="all">All <b id="kc-all">0</b></button><button data-kf="free">Free <b id="kc-free">0</b></button><button data-kf="admin">Admin <b id="kc-admin">0</b></button><button data-kf="expired">Expired/Off</button></div><input id="kq" type="search" placeholder="Search name, email or key"><div class="row"><button class="btn g s" data-bulk="reset">Reset filter usage</button><button class="btn g s" data-bulk="extend">+30d filter</button><button class="btn g s" id="k-csv">Export CSV</button></div></div>
<div class="kgrid" id="keys"></div></section>

<section class="tab" id="t-users" hidden>
<div class="glass card"><div class="row wrapr"><h3 class="grow">Users</h3><input id="uq" type="search" placeholder="Filter by name or email"><button class="btn v s" id="nu-open">+ Create user</button></div>
<div id="nu-box" hidden><div class="fgrid">${inp('nu-name', 'Name', 'text', 'User name')}${inp('nu-email', 'Email', 'email', 'user@mail.com')}${inp('nu-pw', 'Password (6+ chars)', 'password', '••••••')}</div><div class="row"><button class="btn s" id="nu-go">Create user</button><button class="btn g s" id="nu-x">Cancel</button><span class="msg" id="nu-msg"></span></div></div>
<div class="sc"><table><thead><tr><th>Name</th><th>Email</th><th>Login</th><th>IP</th><th>Keys</th><th>Audio</th><th>Video</th><th>Search</th><th>Joined</th><th></th></tr></thead><tbody id="users"></tbody></table></div></div></section>

<section class="tab" id="t-logs" hidden>
<div class="glass card"><div class="row wrapr"><select id="lg-ep"><option value="">All endpoints</option><option value="search">search</option><option value="audio">audio</option><option value="video">video</option><option value="flac">flac</option><option value="suggest">suggest</option><option value="artist">artist</option><option value="trending">trending</option><option value="terabox">terabox</option><option value="ig">ig</option></select>
<select id="lg-st"><option value="">All statuses</option><option value="ok">2xx Success</option><option value="4xx">4xx Client error</option><option value="5xx">5xx Server error</option></select>
<input id="lg-q" type="search" placeholder="Filter by email, key, query or IP" class="grow">
<label class="tg"><input id="lg-live" type="checkbox"><i></i>Live (5s)</label>
<button class="btn g s" id="lg-csv">Export CSV</button></div>
<div class="row wrapr"><button class="btn g s" id="lg-prev">Prev</button><button class="btn g s" id="lg-next">Next</button><span class="mu small" id="lg-p"></span></div>
<div class="sc"><table><thead><tr><th>Time</th><th>Email</th><th>Key</th><th>Endpoint</th><th>Query</th><th>Status</th><th>Latency</th><th>IP</th><th></th></tr></thead><tbody id="logs-tb"></tbody></table></div></div></section>

<section class="tab" id="t-test" hidden>
<div class="glass card"><h3>Admin API Playground</h3><p class="mu">Run live requests against any endpoint using an existing key or a custom key string.</p>
<div class="fgrid"><div class="f"><label for="at-key">Select key</label><select id="at-key"></select></div>${inp('at-custom', 'Or paste key', 'text', 'ak_...')}<div class="f"><label for="at-ep">Endpoint</label><select id="at-ep"><option value="search">search</option><option value="audio">audio</option><option value="video">video</option><option value="flac">flac</option><option value="suggest">suggest</option><option value="artist">artist</option><option value="trending">trending</option><option value="terabox">terabox</option><option value="ig">ig</option></select></div>${inp('at-q', 'Query / Artist / URL', 'text', 'aarzu')}</div>
<div class="row"><button class="btn" id="at-run">Run request</button><button class="btn g s" id="at-cc">Clear server cache</button><div id="at-out" class="row"></div></div>
<div id="at-media" class="mt"></div><pre id="at-pre" hidden></pre></div></section>

<section class="tab" id="t-db" hidden><div class="glass card"><div class="row wrapr"><select id="dbc"></select><input id="dbq" type="search" placeholder="Search email / key / name"><button class="btn g s" id="dbprev">Prev</button><button class="btn g s" id="dbnext">Next</button><span class="mu" id="dbp"></span></div></div>
<div id="dbl"></div><div class="glass card"><h3>Add document</h3><textarea id="dbnew" spellcheck="false">{}</textarea><button class="btn s" id="dbadd">Insert</button></div></section>

<section class="tab" id="t-settings" hidden><div class="glass card"><div class="row wrapr"><h3 class="grow">Global &amp; Upstream Settings</h3><button class="btn g s" id="st-smtp-test" type="button">Test SMTP</button><button class="btn g s" id="st-ping" type="button">Test Upstreams</button></div><div id="st-health" class="row wrapr"></div><div class="fgrid">${inp('st-upstream', 'Primary upstream URL', 'url')}${inp('st-upstream2', 'Backup upstream URL', 'url')}${inp('st-teraboxUpstream', 'Custom Terabox API URL (optional)', 'url')}${inp('st-igUpstream', 'Custom IG API URL (optional)', 'url')}${inp('st-defaultRpm', 'Default requests / min per key')}${inp('st-freeDays', 'Free key valid days')}${inp('st-freeAudio', 'Free audio limit')}${inp('st-freeVideo', 'Free video limit')}${inp('st-freeSearch', 'Free search limit')}${inp('st-banner', 'Site announcement banner (optional)', 'text', 'e.g. New Terabox & IG downloader APIs live!')}${inp('st-googleClientId', 'Google OAuth Client ID (for Google Sign-Up)', 'text', '123456-abc.apps.googleusercontent.com')}${inp('st-googleClientSecret', 'Google OAuth Client Secret (optional override)', 'password', 'GOCSPX-...')}${inp('st-smtpHost', 'SMTP Host (for Email OTP)', 'text', 'smtp.gmail.com')}${inp('st-smtpPort', 'SMTP Port', 'number', '465')}${inp('st-smtpUser', 'SMTP Email / User', 'email', 'yourname@gmail.com')}${inp('st-smtpPass', 'SMTP App Password', 'password', '16-char app password')}${inp('st-smtpFrom', 'SMTP From Email (optional)', 'email', 'noreply@yourdomain.com')}
<div class="f span2"><label for="st-blockedIps">Blocked IPs (comma or newline separated)</label><textarea id="st-blockedIps" style="min-height:76px" placeholder="e.g. 185.19.1.5, 45.22.10.1"></textarea></div></div>
<div class="row wrapr tgs">${tog('st-on-audio', 'Audio on')}${tog('st-on-video', 'Video on')}${tog('st-on-search', 'Search on')}${tog('st-on-flac', 'FLAC on')}${tog('st-on-suggest', 'Suggest on')}${tog('st-on-artist', 'Artist on')}${tog('st-on-trending', 'Trending on')}${tog('st-on-terabox', 'Terabox on')}${tog('st-on-ig', 'IG on')}${tog('st-requireEmailOtp', 'Require Email OTP on Login/Signup (needs SMTP)')}${tog('st-maintenance', 'Maintenance mode (blocks all)')}</div>
<div class="mu small" style="margin-top:8px"><b>SMTP Email OTP Setup (Gmail):</b> Enable 2-Step Verification on Google Account → create an <b>App Password</b> → set Host <code>smtp.gmail.com</code>, Port <code>465</code>, User <code>your@gmail.com</code>, Password <code>16-char App Password</code> → Save Settings → click <b>Test SMTP</b>. Leave <i>Require Email OTP</i> off to allow password login/signup immediately without SMTP.</div>
<div class="row"><button class="btn" id="sv">Save settings</button></div>
<h3 class="danger">Danger zone</h3><div class="row wrapr"><button class="btn g s" id="cc">Clear media &amp; key cache</button><button class="btn g s" id="ra">Reset all usage</button><button class="btn r s" id="cl">Clear all logs</button></div></div></section></div>`,
  { nav: false, attr: ` data-admin="${esc(AP)}"`, src: ['https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js', `/admin.js?v=${V}`] });
app.get(AP, (req, res) => { res.set('Cache-Control', 'no-store'); res.send(isAdmin(req) ? ADMIN_PANEL() : ADMIN_LOGIN); });
app.post(AP + '/login', limiter(8, 60000), (req, res) => {
  const a = crypto.createHash('sha256').update(String(req.body.password || '')).digest(), b = crypto.createHash('sha256').update(String(ADMIN_PASS)).digest();
  if (!ADMIN_PASS || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Wrong admin password.' });
  setCookie(req, res, 'ak', sign({ admin: true }, ADMIN_DAYS + 'd'), ADMIN_DAYS); res.json({ ok: true });
});
app.get(AP + '/logout', (req, res) => { res.clearCookie('ak'); res.redirect(AP); });
const swState = async () => { const s = await getSet(); return { useBackup: !!s.useBackup, hasBackup: !!s.upstream2, maintenance: !!s.maintenance, freeOff: !!s.freeOff }; };
const A = express.Router(); app.use(AP + '/api', (req, res, next) => isAdmin(req) ? next() : res.status(401).json({ error: 'admin only' }), (req, res, next) => { res.set('Cache-Control', 'no-store'); if (req.method !== 'GET') kc.clear(); next(); }, A);
A.get('/stats', wrap(async (req, res) => {
  flush(); const now = new Date(), since = new Date(now - 864e5), bad = { $cond: [{ $gte: ['$status', 400] }, 1, 0] };
  const [tot, hourly, eps, codes, recent, users, keys, ips, used, types, topQueries, topKeys] = await Promise.all([
    Log.aggregate([{ $group: { _id: null, n: { $sum: 1 }, err: { $sum: bad }, ms: { $avg: '$ms' } } }]),
    Log.aggregate([{ $match: { t: { $gte: since } } }, { $group: { _id: { $dateTrunc: { date: '$t', unit: 'hour' } }, n: { $sum: 1 }, err: { $sum: bad } } }]),
    Log.aggregate([{ $group: { _id: '$ep', n: { $sum: 1 }, err: { $sum: bad }, ms: { $avg: '$ms' } } }, { $sort: { n: -1 } }]),
    Log.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    Log.find().sort({ t: -1 }).limit(15).lean(), User.estimatedDocumentCount(), Key.estimatedDocumentCount(),
    Log.aggregate([{ $match: { t: { $gte: since } } }, { $group: { _id: '$ip' } }, { $count: 'n' }]).then(a => a[0]?.n || 0),
    Key.aggregate([{ $group: { _id: null, a: { $sum: '$used.audio' }, v: { $sum: '$used.video' }, s: { $sum: '$used.search' } } }]), keyCounts(),
    Log.aggregate([{ $match: { q: { $nin: ['', null] } } }, { $group: { _id: { q: '$q', ep: '$ep' }, n: { $sum: 1 }, ms: { $avg: '$ms' } } }, { $sort: { n: -1 } }, { $limit: 8 }]),
    Key.find().sort({ 'used.audio': -1, 'used.search': -1 }).limit(6).select('name email used plan active').lean()]);
  const t = tot[0] || { n: 0, err: 0, ms: 0 }, map = new Map(hourly.map(h => [+h._id, h])), hrs = [];
  for (let i = 23; i >= 0; i--) { const d = new Date(now); d.setMinutes(0, 0, 0); d.setHours(d.getHours() - i); const h = map.get(+d) || { n: 0, err: 0 }; hrs.push({ label: d.getHours() + ':00', ok: h.n - h.err, err: h.err }); }
  const mc = cacheStats();
  res.json({
    total: t.n, ok: t.n - t.err, err: t.err, avgMs: Math.round(t.ms || 0), users, keys, ips, used: used[0] || {}, types, sw: await swState(), hrs, eps, codes, recent, topQueries, topKeys,
    sys: { uptime: Math.round(process.uptime()), memMb: Math.round(process.memoryUsage().rss / 1048576), dbOk: mongoose.connection.readyState === 1, keyCacheSize: kc.size, mediaEntries: mc.entries, mediaMb: +(mc.bytes / 1048576).toFixed(1) }
  });
}));
A.get('/logs', wrap(async (req, res) => {
  flush();
  const pg = Math.max(0, +req.query.page || 0), ep = String(req.query.ep || '').trim(), st = String(req.query.st || '').trim(), q = String(req.query.q || '').trim();
  const f = {};
  if (ep) f.ep = ep;
  if (st === 'ok') f.status = { $lt: 400 };
  else if (st === '4xx') f.status = { $gte: 400, $lt: 500 };
  else if (st === '5xx') f.status = { $gte: 500 };
  if (q) { const r = new RegExp(escRe(q), 'i'); f.$or = [{ email: r }, { key: r }, { q: r }, { ip: r }]; }
  const [list, total] = await Promise.all([Log.find(f).sort({ t: -1 }).skip(pg * 30).limit(30).lean(), Log.countDocuments(f)]);
  res.json({ list, total });
}));
A.post('/cache/clear', wrap(async (req, res) => { kc.clear(); paid.clear(); hits.clear(); cache = null; clearCache(); res.json({ ok: true }); }));
A.post('/upstream/test', wrap(async (req, res) => {
  const s = await getSet();
  const check = async (url) => {
    if (!url) return { ok: false, ms: 0, status: 0, error: 'Not configured' };
    const t0 = Date.now(), ac = new AbortController(), tm = setTimeout(() => ac.abort(), 12000);
    try { const r = await fetch(url + '/search?q=aarzu', { signal: ac.signal }); return { ok: r.ok, status: r.status, ms: Date.now() - t0 }; }
    catch (e) { return { ok: false, status: 0, ms: Date.now() - t0, error: e.message || 'Timeout' }; }
    finally { clearTimeout(tm); }
  };
  const [primary, backup] = await Promise.all([check(s.upstream), check(s.upstream2)]);
  res.json({ primary, backup, active: s.useBackup && s.upstream2 ? 'backup' : 'primary' });
}));
A.post('/ips/block', wrap(async (req, res) => {
  const ip = String(req.body.ip || '').trim(); if (!ip) return res.status(400).json({ error: 'IP required' });
  const s = await getSet(), list = Array.from(new Set([...(s.blockedIps || []), ip]));
  await Setting.findByIdAndUpdate('main', { blockedIps: list }, { upsert: true }); cache = null;
  res.json({ ok: true, blockedIps: list });
}));
A.post('/smtp/test', wrap(async (req, res) => {
  const s = await getSet(), to = (s.smtpUser || SMTP_USER || '').trim();
  if (!to) return res.status(400).json({ error: 'Save SMTP Host, User & App Password first.' });
  const r = await sendOtpMail(s, to, '123456', 'login');
  res.json(r.sent ? { ok: true, msg: 'Test OTP email sent to ' + to } : { ok: false, error: 'SMTP failed: ' + (r.reason || 'unknown error') });
}));
A.post('/users', wrap(async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 40), email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  if (!EMAIL_RE.test(email) || pw.length < 6) return res.status(400).json({ error: 'Valid email and password (6+ chars) required.' });
  if (await User.exists({ email })) return res.status(409).json({ error: 'Email already exists.' });
  res.json(await User.create({ name: name || email.split('@')[0], email, hash: await bcrypt.hash(pw, 10), emailVerified: true }));
}));
A.post('/users/:id/toggle-keys', wrap(async (req, res) => {
  const u = await User.findById(req.params.id); if (!u) return res.status(404).json({ error: 'User not found' });
  await Key.updateMany({ email: u.email }, { $set: { active: !!req.body.active } });
  res.json({ ok: true });
}));
A.get('/users', wrap(async (req, res) => {
  const [us, ks] = await Promise.all([User.find().sort({ createdAt: -1 }).limit(500).select('-hash').lean(), Key.aggregate([{ $group: { _id: '$email', n: { $sum: 1 }, a: { $sum: '$used.audio' }, v: { $sum: '$used.video' }, s: { $sum: '$used.search' } } }])]);
  const c = {}; ks.forEach(k => c[k._id] = k); res.json(us.map(u => ({ ...u, keys: c[u.email]?.n || 0, a: c[u.email]?.a || 0, v: c[u.email]?.v || 0, s: c[u.email]?.s || 0 })));
}));
A.delete('/users/:id', wrap(async (req, res) => { const u = await User.findByIdAndDelete(req.params.id); if (u) await Key.deleteMany({ email: u.email }); res.json({ ok: true }); }));
A.get('/keys', wrap(async (req, res) => {
  const f = {}, t = req.query.type, q = String(req.query.q || '').trim();
  if (t === 'free') f.plan = 'free'; else if (t === 'admin') { f.createdBy = 'admin'; f.plan = { $ne: 'free' }; } else if (t === 'expired') f.$or = [{ active: false }, { expiresAt: { $lt: new Date() } }];
  if (q) { const r = new RegExp(escRe(q), 'i'); f.$and = [...(f.$or ? [{ $or: f.$or }] : []), { $or: [{ email: r }, { name: r }, { key: r }] }]; delete f.$or; }
  const [list, counts] = await Promise.all([Key.find(f).sort({ createdAt: -1 }).limit(300).lean(), keyCounts()]); res.json({ list, counts });
}));
A.post('/keys/bulk', wrap(async (req, res) => {
  const t = req.body.type, act = req.body.action, f = {};
  if (t === 'free') f.plan = 'free'; else if (t === 'admin') { f.createdBy = 'admin'; f.plan = { $ne: 'free' }; } else if (t === 'expired') f.$or = [{ active: false }, { expiresAt: { $lt: new Date() } }];
  if (act === 'reset') await Key.updateMany(f, { $set: { used: { audio: 0, video: 0, search: 0 } } });
  else if (act === 'extend') { const ks = await Key.find(f).lean(); for (const k of ks) { const b = k.expiresAt && k.expiresAt > new Date() ? new Date(k.expiresAt) : new Date(); b.setDate(b.getDate() + 30); await Key.updateOne({ _id: k._id }, { $set: { expiresAt: b } }); } }
  else return res.status(400).json({ error: 'Unknown bulk action' });
  res.json({ ok: true });
}));
const cleanList = (v, eps) => (Array.isArray(v) ? v : String(v || '').split(/[,\s]+/)).map(x => x.trim()).filter(x => x && (!eps || Object.hasOwn(EP, x)));
A.post('/keys', wrap(async (req, res) => {
  const b = req.body, s = await getSet(), free = b.type === 'free', email = String(b.email || '').trim().toLowerCase() || 'admin', custom = String(b.custom || '').trim();
  if (custom && !KEY_RE.test(custom)) return res.status(400).json({ error: KEY_ERR });
  const days = b.days === '' || b.days == null ? (free ? s.freeDays : 0) : num(b.days);
  try {
    res.json(await Key.create({
      key: custom || newKey(), custom: !!custom, name: String(b.name || '').trim().slice(0, 40) || (free ? 'Free key' : 'Admin key'), note: String(b.note || '').trim().slice(0, 120),
      allowedEps: cleanList(b.allowedEps, true), allowedIps: cleanList(b.allowedIps, false),
      email, user: (await User.findOne({ email }).select('_id').lean())?._id,
      plan: free ? 'free' : (b.plan === 'free' ? 'free' : 'paid'), createdBy: 'admin', rpm: num(b.rpm) > 0 ? num(b.rpm) : s.defaultRpm, expiresAt: days > 0 ? new Date(Date.now() + days * 864e5) : undefined,
      limits: { audio: lim(b.audio, free ? s.freeAudio : 0), video: lim(b.video, free ? s.freeVideo : 0), search: lim(b.search, free ? s.freeSearch : 0) }
    }));
  } catch (e) { if (isDup(e)) return res.status(409).json({ error: 'This key already exists. Pick another one.' }); throw e; }
}));
A.patch('/keys/:id', wrap(async (req, res) => {
  const b = req.body, s = await getSet(), set = { limits: { audio: num(b.audio), video: num(b.video), search: num(b.search) }, rpm: num(b.rpm) > 0 ? num(b.rpm) : s.defaultRpm, active: !!b.active, plan: b.plan === 'free' ? 'free' : 'paid' }, upd = { $set: set };
  if (b.name != null) set.name = String(b.name).trim().slice(0, 40) || 'API key';
  if (b.note != null) set.note = String(b.note).trim().slice(0, 120);
  if (b.allowedEps != null) set.allowedEps = cleanList(b.allowedEps, true);
  if (b.allowedIps != null) set.allowedIps = cleanList(b.allowedIps, false);
  if (b.expiresAt) set.expiresAt = new Date(b.expiresAt + 'T23:59:59Z'); else upd.$unset = { expiresAt: 1 };
  if (b.resetUsage) set.used = { audio: 0, video: 0, search: 0 };
  res.json(await Key.findByIdAndUpdate(req.params.id, upd, { new: true }));
}));
A.post('/keys/:id/set', wrap(async (req, res) => { // custom key string, same limits/usage
  const k = String(req.body.key || '').trim(); if (!KEY_RE.test(k)) return res.status(400).json({ error: KEY_ERR });
  try { res.json(await Key.findByIdAndUpdate(req.params.id, { key: k, custom: true }, { new: true })); } catch (e) { if (isDup(e)) return res.status(409).json({ error: 'This key already exists. Pick another one.' }); throw e; }
}));
A.delete('/keys/:id', wrap(async (req, res) => { await Key.findByIdAndDelete(req.params.id); res.json({ ok: true }); }));
A.post('/keys/:id/regen', wrap(async (req, res) => res.json(await Key.findByIdAndUpdate(req.params.id, { key: newKey(), custom: false }, { new: true }))));
A.post('/users/:id/password', wrap(async (req, res) => { const p = String(req.body.password || ''); if (p.length < 6) return res.status(400).json({ error: 'Password needs 6+ characters.' }); await User.findByIdAndUpdate(req.params.id, { hash: await bcrypt.hash(p, 10) }); res.json({ ok: true }); }));
A.post('/users/:id/reset-usage', wrap(async (req, res) => { const u = await User.findById(req.params.id); if (u) await Key.updateMany({ email: u.email }, { $set: { used: { audio: 0, video: 0, search: 0 } } }); res.json({ ok: true }); }));
A.post('/reset-all-usage', wrap(async (req, res) => { await Key.updateMany({}, { $set: { used: { audio: 0, video: 0, search: 0 } } }); res.json({ ok: true }); }));
A.delete('/logs', wrap(async (req, res) => { flush(); await Log.deleteMany({}); res.json({ ok: true }); }));
A.post('/switch', wrap(async (req, res) => { // one-click global switches
  const s = await getSet(), w = req.body.what;
  if (w === 'source' && !s.upstream2) return res.status(400).json({ error: 'Set a backup upstream URL in Settings first.' });
  const upd = w === 'maintenance' ? { maintenance: !s.maintenance } : w === 'free' ? { freeOff: !s.freeOff } : w === 'source' ? { useBackup: !s.useBackup } : null;
  if (!upd) return res.status(400).json({ error: 'Unknown switch.' });
  await Setting.findByIdAndUpdate('main', upd, { upsert: true }); cache = null; res.json(await swState());
}));
/* DB manager */
const COLS = { users: User, keys: Key, logs: Log, settings: Setting }, isOid = id => /^[a-f0-9]{24}$/i.test(id), oid = id => isOid(id) ? new mongoose.Types.ObjectId(id) : id;
const revive = d => { for (const k of ['createdAt', 'expiresAt', 't']) if (typeof d[k] === 'string') d[k] = new Date(d[k]); if (typeof d.user === 'string' && isOid(d.user)) d.user = oid(d.user); return d; };
A.get('/db', wrap(async (req, res) => res.json(await Promise.all(Object.keys(COLS).map(async name => ({ name, n: await COLS[name].estimatedDocumentCount() }))))));
A.get('/db/:c', wrap(async (req, res) => {
  const M = COLS[req.params.c]; if (!M) return res.status(404).json({ error: 'no such collection' });
  const pg = Math.max(0, +req.query.page || 0), q = escRe(String(req.query.q || '').trim());
  const f = q ? { $or: ['email', 'key', 'name', 'ep', 'q', 'ip'].map(x => ({ [x]: new RegExp(q, 'i') })) } : {};
  const [docs, total] = await Promise.all([M.collection.find(f).sort({ _id: -1 }).skip(pg * 20).limit(20).toArray(), M.collection.countDocuments(f)]);
  docs.forEach(d => delete d.hash); res.json({ docs, total });
}));
A.put('/db/:c/:id', wrap(async (req, res) => {
  const M = COLS[req.params.c]; if (!M) return res.status(404).json({ error: 'no such collection' });
  const _id = oid(req.params.id), old = await M.collection.findOne({ _id }); if (!old) return res.status(404).json({ error: 'not found' });
  const d = revive({ ...req.body }); delete d._id; if (old.hash) d.hash = old.hash;
  await M.collection.replaceOne({ _id }, d); cache = null; res.json({ ok: true });
}));
A.post('/db/:c', wrap(async (req, res) => { const M = COLS[req.params.c]; if (!M) return res.status(404).json({ error: 'no such collection' }); const r = await M.collection.insertOne(revive({ ...req.body })); cache = null; res.json({ ok: true, id: r.insertedId }); }));
A.delete('/db/:c/:id', wrap(async (req, res) => { const M = COLS[req.params.c]; if (!M) return res.status(404).json({ error: 'no such collection' }); await M.collection.deleteOne({ _id: oid(req.params.id) }); cache = null; res.json({ ok: true }); }));
A.get('/settings', wrap(async (req, res) => res.json(settingsView(await getSet()))));
A.post('/settings', wrap(async (req, res) => {
  const b = req.body, n = (v, d) => num(v) > 0 ? num(v) : d;
  await Setting.findByIdAndUpdate('main', { upstream: String(b.upstream || DEFAULTS.upstream).trim().replace(/\/+$/, ''), upstream2: String(b.upstream2 || '').trim().replace(/\/+$/, ''), teraboxUpstream: String(b.teraboxUpstream || '').trim().replace(/\/+$/, ''), igUpstream: String(b.igUpstream || '').trim().replace(/\/+$/, ''), defaultRpm: n(b.defaultRpm, DEFAULTS.defaultRpm), freeDays: n(b.freeDays, DEFAULTS.freeDays), freeAudio: num(b.freeAudio), freeVideo: num(b.freeVideo), freeSearch: num(b.freeSearch), maintenance: !!b.maintenance, off: Array.isArray(b.off) ? b.off.filter(x => Object.hasOwn(EP, x)) : [], banner: String(b.banner || '').trim().slice(0, 240), blockedIps: cleanList(b.blockedIps, false), googleClientId: String(b.googleClientId || '').trim(), ...(b.googleClientSecret ? { googleClientSecret: String(b.googleClientSecret).trim() } : {}), smtpHost: String(b.smtpHost || '').trim(), smtpPort: num(b.smtpPort) || 465, smtpUser: String(b.smtpUser || '').trim(), ...(b.smtpPass ? { smtpPass: String(b.smtpPass) } : {}), smtpFrom: String(b.smtpFrom || '').trim(), requireEmailOtp: !!b.requireEmailOtp }, { upsert: true });
  cache = null; res.json({ ok: true, settings: settingsView(await getSet()) });
}));

/* ── PUBLIC PAGES ── */
const tgUrl = msg => `https://t.me/${encodeURIComponent(DEV)}?text=${encodeURIComponent(msg)}`;
const pricingGrid = (s, u) => {
  const plan = (num, title, price, sub, perks, href, cta, feat = false) => `<article class="t-ep-card t-price-card${feat ? ' featured' : ''} reveal"><span class="t-ep-num">.${num}</span>${feat ? '<span class="t-pop-tag">POPULAR</span>' : ''}<h3>${title}</h3><div class="t-price-val">${price}<span>${sub}</span></div><div class="t-ep-rule"></div><ul class="t-perks">${perks.map(p => `<li>${p}</li>`).join('')}</ul><a class="btn ${feat ? '' : 'g'} s" href="${href}"${href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${cta}</a></article>`;
  return `<div class="t-ep-grid">${plan('01', 'Free Plan', '₹0', '/ forever', [`${s.freeAudio > 0 ? s.freeAudio : 'Unlimited'} Audio & FLAC`, `${s.freeVideo > 0 ? s.freeVideo : 'Unlimited'} Video Streams`, `${s.freeSearch > 0 ? s.freeSearch : 'Unlimited'} Search · TB · IG`, `${s.freeDays} Days Validity · ${s.defaultRpm} RPM`], u ? '/dashboard' : '/login', u ? 'Open Dashboard' : 'Start Free')}
  ${plan('02', 'Starter Bot', '₹49', '/ month', ['5,000 Audio & FLAC Plays', '500 HD Video Streams', '10,000 Search · Terabox · IG', '60 req/min · Instant Key'], tgUrl(`Hi @${DEV}, I want to buy Starter Bot Plan (₹49/mo)`), `Buy @${esc(DEV)}`)}
  ${plan('03', 'Pro Music', '₹179', '/ month', ['25,000 Audio & FLAC Plays', '3,000 HD Video Streams', '50,000 Search · Terabox · IG', '150 req/min · Backup Failover'], tgUrl(`Hi @${DEV}, I want to buy Pro Music Plan (₹179/mo)`), `Buy @${esc(DEV)}`, true)}
  ${plan('04', 'VIP Unlimited', '₹319', '/ month', ['Unlimited Audio, Video & FLAC', 'Unlimited Search, Terabox & IG', '300+ req/min · Custom Key Name', 'Priority Support & Uptime'], tgUrl(`Hi @${DEV}, I want to buy VIP Unlimited Plan (₹319/mo)`), `DM @${esc(DEV)}`)}</div>`;
};
const paidBanner = () => `<div class="glass card t-paid-box" id="paid-api"><div class="row wrapr"><div class="grow"><h3>Paid API &amp; Pricing</h3><p class="mu">High-speed music streaming, lossless FLAC, Terabox &amp; IG downloader access with custom limits. Paid API lene ke liye Telegram par message karo: <a href="https://t.me/${esc(DEV)}" target="_blank" rel="noopener"><b>@${esc(DEV)}</b></a></p></div><div class="row"><a class="btn" href="https://t.me/${esc(DEV)}" target="_blank" rel="noopener">Contact @${esc(DEV)}</a><a class="btn g" href="/pricing">View Plans</a></div></div></div>`;
const brandStrip = () => BRANDS.length ? `<div class="brands"><span>Works with</span>${BRANDS.slice(0, 5).map(b => `<span class="bchip"><img src="${esc(b.logo)}" alt="${esc(b.name || '')}" height="22" loading="lazy">${b.name && b.label !== false ? esc(b.name) : ''}</span>`).join('')}</div>` : '';
const appsShowcase = () => BRANDS.length ? `<section class="t-apps-sec"><div class="wrap"><div class="t-apps-head reveal"><span class="t-sec-tag"><i class="t-sq"></i> BUILT FOR MUSIC APPS &amp; BOTS</span><span class="mu small">Spotify · YouTube Music · Apple Music · SoundCloud · Telegram · Discord · IG · Terabox</span></div><div class="t-apps-grid">${BRANDS.map((b, i) => `<div class="t-app-tile reveal" style="--i:${i}"><div class="t-app-ic"><img src="${esc(b.logo)}" alt="${esc(b.name || '')}" loading="lazy"></div><span>${esc(b.name || '')}</span></div>`).join('')}</div></div></section>` : '';
app.get('/', wrap(async (req, res) => {
  const [s, u] = await Promise.all([getSet(), me(req)]);
  const banner = s.banner ? `<div class="t-announce"><div class="wrap">${esc(s.banner)}</div></div>` : '';
  const statItem = (n, a, b) => `<div class="t-stat reveal"><div class="t-stat-num"><span class="plus">+</span><span ${n > 0 ? `data-count="${n}"` : ''}>${n > 0 ? n : '∞'}</span></div><div class="t-stat-lbl">${a}<span>${b}</span></div></div>`;
  const epCard = (num, title, desc, path, quota, href, cta) => `<article class="t-ep-card reveal"><span class="t-ep-num">.${num}</span><h3>${title}</h3><div class="t-ep-rule"></div><p>${desc}</p><div class="t-ep-code">${path}</div><div class="t-ep-quota">${quota}</div><a class="btn s" href="${href}">${cta}</a></article>`;
  res.send(page('Nazriya Music API', `${banner}
<section class="t-hero"><div class="wrap t-hero-grid">
  <div class="t-hero-l anim-in">
    <div>
      <span class="t-live-tag ${s.maintenance ? 'maint' : ''}"><i></i>${s.maintenance ? 'Under maintenance' : 'All systems playing'}</span>
      <div class="t-title-wrap"><span class="t-vert">MUSIC API</span><h1 class="t-hero-h1">AUDIO<span class="dot">.</span></h1></div>
      <div class="t-sub-bullet"><i class="t-sq"></i><span>ONE API KEY<br>SEVEN ENDPOINTS</span></div>
    </div>
    <span class="t-arrow" aria-hidden="true">←</span>
  </div>
  <div class="t-hero-c anim-in d1" id="hero-stage">
    <div class="t-sonic-ring" aria-hidden="true"></div>
    <div class="t-sonic-ring s2" aria-hidden="true"></div>
    <div class="t-circle-ring" aria-hidden="true"></div>
    <div class="t-circle t-circle-art" aria-hidden="true"></div>
    <span class="t-note n1" aria-hidden="true">♪</span>
    <span class="t-note n2" aria-hidden="true">♫</span>
    <div class="t-hero-art t-hero-vid-wrap" id="hero-vid-stage">
      <video class="t-hero-vid is-on" style="--pos:64% 44%" src="/img/hypnotic-eyes.webm" poster="/img/hypnotic-eyes-poster.jpg" autoplay loop muted playsinline preload="auto" aria-label="Hypnotic eyes animated anime visual"></video>
      <video class="t-hero-vid" style="--pos:54% 48%" src="/img/purple-red-gaze.webm" poster="/img/purple-red-gaze-poster.jpg" loop muted playsinline preload="metadata" aria-label="Purple-red gaze animated anime visual"></video>
      <video class="t-hero-vid" style="--pos:58% 40%" src="/img/enchanted-gaze.webm" poster="/img/enchanted-gaze-poster.jpg" loop muted playsinline preload="metadata" aria-label="Enchanted gaze animated anime visual"></video>
    </div>
    <div class="t-vid-dots" aria-label="Switch animated visual">
      <button class="is-on" type="button" data-vid="0" aria-label="Hypnotic Eyes"></button>
      <button type="button" data-vid="1" aria-label="Purple Red Gaze"></button>
      <button type="button" data-vid="2" aria-label="Enchanted Gaze"></button>
    </div>
    <a class="t-hero-badge" href="/docs"><div class="eq sm" aria-hidden="true">${'<i></i>'.repeat(6)}</div><span>HI-RES STREAM · 24-BIT</span></a>
  </div>
  <div class="t-hero-r anim-in d2">
    <div class="t-edition"><span>EDITION</span><strong>2026</strong></div>
    <div class="t-hero-copy">
      <h2>START STREAMING MUSIC IN ONE KEY</h2>
      <p>Search songs, then stream lossless FLAC, audio and video with HTTP Range seeking. Start free with ${s.freeAudio > 0 ? s.freeAudio : 'unlimited'} audio plays, upgrade when your bot grows.</p>
      <div class="t-hero-btns">
        <a class="btn big" href="${u ? '/dashboard' : '/login'}">${u ? 'Open dashboard' : "Let's start"}</a>
        <a class="btn ghost-link" href="/docs">Read more</a>
      </div>
      ${brandStrip()}
    </div>
    <span class="t-arrow" aria-hidden="true">→</span>
  </div>
</div></section>

<section class="t-stats"><div class="wrap t-stats-grid">
  ${statItem(s.freeAudio, 'FREE', 'AUDIO PLAYS')}
  ${statItem(s.freeVideo, 'FREE', 'VIDEO STREAMS')}
  ${statItem(s.freeSearch, 'FREE', 'SEARCH QUERIES')}
</div></section>

<div class="t-marquee" aria-hidden="true"><div class="t-marquee-track"><span>AUDIO STREAMING</span><i>■</i><span>LOSSLESS FLAC</span><i>■</i><span>HD MUSIC VIDEO</span><i>■</i><span>TERABOX DOWNLOADER</span><i>■</i><span>INSTAGRAM DOWNLOADER</span><i>■</i><span>HTTP RANGE SEEKING</span><i>■</i><span>CORS ENABLED</span><i>■</i><span>AUDIO STREAMING</span><i>■</i><span>LOSSLESS FLAC</span><i>■</i><span>HD MUSIC VIDEO</span><i>■</i><span>TERABOX DOWNLOADER</span><i>■</i><span>INSTAGRAM DOWNLOADER</span><i>■</i><span>HTTP RANGE SEEKING</span><i>■</i><span>CORS ENABLED</span><i>■</i></div></div>

${appsShowcase()}

<section class="t-orbit-sec reveal">
  <span class="t-side-note left" aria-hidden="true"><i class="t-sq"></i> DISCOVER ENDPOINTS</span>
  <span class="t-side-note right" aria-hidden="true"><i class="t-sq"></i> DISCOVER ENDPOINTS</span>
  <div class="wrap">
    <div class="t-orbit-box">
      <div class="t-orbit-ring" aria-hidden="true"><span class="t-orbit-dot d1"></span><span class="t-orbit-dot d2"></span><span class="t-orbit-dot d3"></span></div>
      <h2>STREAM<span>WITHOUT</span>LIMITS</h2>
    </div>
    <div class="t-orbit-foot">
      <a href="#endpoints">EXPLORE</a>
      <a class="t-down" href="#media-showcase" aria-label="Scroll to music media">↓</a>
      <a href="/docs">DOCS</a>
    </div>
  </div>
</section>

<section class="t-media-sec" id="media-showcase"><div class="wrap">
  <div class="t-sec-head reveal">
    <h2>MUSIC <em>Media &amp; Video.</em></h2>
    <span class="t-sec-tag"><i class="t-sq"></i> AUDIO · FLAC · HD VIDEO</span>
  </div>
  <div class="t-media-grid">
    <a class="t-media-card reveal" href="/docs#audio">
      <div class="t-media-img"><img src="/img/anime-studio.jpg" alt="Anime night music studio with purple audio waveforms" loading="lazy"><span class="t-media-tag">AUDIO · /api/audio</span></div>
      <div class="t-media-body"><h3>Studio Audio Stream</h3><p>Fast low-latency MP3/AAC streams built for Telegram bots, Discord players, and web apps.</p></div>
    </a>
    <a class="t-media-card vinyl reveal" href="/redocs#flac">
      <div class="t-media-img"><img src="/img/anime-vinyl.jpg" alt="Anime glowing violet vinyl turntable spinning" loading="lazy"><span class="t-media-tag">LOSSLESS · /api/flac</span></div>
      <div class="t-media-body"><h3>Lossless FLAC Audio</h3><p>Uncompressed audiophile-grade FLAC playback with full HTTP Range byte-seeking support.</p></div>
    </a>
    <a class="t-media-card reveal" href="/docs#video">
      <div class="t-media-img"><img src="/img/anime-concert.jpg" alt="Anime DJ live concert stage with purple spotlights" loading="lazy"><span class="t-media-tag live">● VIDEO · /api/video</span></div>
      <div class="t-media-body"><h3>HD Music Video</h3><p>Direct MP4 music video streaming with instant forward/back seek caching for 30 minutes.</p></div>
    </a>
  </div>
</div></section>

<section class="t-ep-sec" id="endpoints"><div class="wrap">
  <div class="t-sec-head reveal">
    <h2>EXPLORE <em>Your Endpoints.</em></h2>
    <span class="t-sec-tag"><i class="t-sq"></i> EDITION 2026</span>
  </div>
  <div class="t-ep-grid">
    ${epCard('01', 'Search', 'Find songs by name or artist and return rich track metadata to your users.', '/api/search?q=aarzu', `${s.freeSearch > 0 ? s.freeSearch : '∞'} free requests`, '/docs#search', 'Read docs')}
    ${epCard('02', 'Audio', 'Stream playable audio for music bots and web players with full Range seeking.', '/api/audio?q=aarzu', `${s.freeAudio > 0 ? s.freeAudio : '∞'} free requests`, '/docs#audio', 'Read docs')}
    ${epCard('03', 'Video', 'Stream playable video for video-chat bots and media players with instant seeking.', '/api/video?q=aarzu', `${s.freeVideo > 0 ? s.freeVideo : '∞'} free requests`, '/docs#video', 'Read docs')}
    ${epCard('04', 'FLAC', 'Deliver lossless high-definition FLAC audio streams using your audio quota.', '/api/flac?q=ishq', 'Uses Audio quota', '/redocs#flac', 'View endpoint')}
    ${epCard('05', 'Suggest', 'Live autocomplete search suggestions while users type song queries.', '/api/suggest?q=arijit', 'Uses Search quota', '/redocs#suggest', 'View endpoint')}
    ${epCard('06', 'Artist', 'Fetch complete artist profile details and discography tracks in one call.', '/api/artist?name=arijit', 'Uses Search quota', '/redocs#artist', 'View endpoint')}
    ${epCard('07', 'Trending', 'Retrieve currently trending tracks with customizable result count (1–100).', '/api/trending?n=20', 'Uses Search quota', '/redocs#trending', 'View endpoint')}
    ${epCard('08', 'Terabox', 'Extract fast direct download links, file size, and thumbnails from Terabox URLs.', '/api/terabox?url=…', 'Uses Search quota', '/redocs#terabox', 'View endpoint')}
    ${epCard('09', 'Instagram', 'Download public Instagram Reels, Posts, Carousels, and IGTV videos cleanly.', '/api/ig?url=…', 'Uses Search quota', '/redocs#ig', 'View endpoint')}
    ${epCard('10', 'OpenAPI', 'Import the complete OpenAPI 3.0.3 schema directly into Postman or Insomnia.', '/openapi.json', 'Machine-readable spec', '/openapi.json', 'Open JSON')}
  </div>
</div></section>

<section class="t-feat-sec"><div class="wrap">
  <div class="t-sec-head reveal">
    <h2>BUILT FOR <em>Speed &amp; Scale.</em></h2>
    <span class="t-sec-tag"><i class="t-sq"></i> INFRASTRUCTURE 2026</span>
  </div>
  <div class="t-feat-grid">
    <div class="t-feat-card reveal"><span class="t-feat-ic">⚡</span><h3>Edge RAM + Seek Cache</h3><p>Hot JSON queries and audio/video segments stay warm in RAM with 30-minute zero-quota seek replays.</p></div>
    <div class="t-feat-card reveal"><span class="t-feat-ic">🎧</span><h3>24-Bit FLAC &amp; 320kbps</h3><p>Studio-grade lossless FLAC, low-latency MP3/AAC streams, and crisp HD MP4 music video delivery.</p></div>
    <div class="t-feat-card reveal"><span class="t-feat-ic">📦</span><h3>Terabox &amp; IG Native</h3><p>Extract direct download URLs from Terabox shares and Instagram Reels/Posts without extra scrapers.</p></div>
    <div class="t-feat-card reveal"><span class="t-feat-ic">🛡️</span><h3>1-IP Guard &amp; Email OTP</h3><p>Strict 1-account-per-IP fair-use shield, Google Sign-Up, and verified 6-digit login protection.</p></div>
  </div>
</div></section>

<section class="t-console-sec" id="integrate"><div class="wrap t-console-wrap">
  <div class="t-play-banner reveal">
    <span class="t-sec-tag"><i class="t-sq"></i> DEVELOPER QUICKSTART</span>
    <div class="t-play-row">
      <span class="t-play-word">BUILD</span>
      <span class="t-play-word ac">FAST</span>
    </div>
    <p class="mu">Drop one HTTP call into your Telegram bot, Discord player, or web app. Switch SDK languages on the right or open your Dashboard tester.</p>
    <div class="row mt wrapr">
      <a class="btn" href="${u ? '/dashboard' : '/login'}">${u ? 'Open Dashboard' : 'Get Free Key'}</a>
      <a class="btn g" href="/redocs">All 9 Endpoints</a>
      <a class="btn g" href="/pricing">Paid Plans</a>
    </div>
  </div>
  <div class="console t-sdk-card reveal" id="sdk-hub" aria-label="SDK Code Switcher">
    <div class="t-sdk-top">
      <div class="t-sdk-tabs" role="tablist">
        <button class="is-on" type="button" data-sdk="py">Python</button>
        <button type="button" data-sdk="js">Node.js</button>
        <button type="button" data-sdk="curl">cURL</button>
        <button type="button" data-sdk="tg">Telegram Bot</button>
      </div>
      <span class="pill ok">LIVE API</span>
    </div>
    <pre class="cp" data-sdk-code="py"><span class="c">import</span> requests

r = requests.get(<span class="s">"/api/audio"</span>,
  params={<span class="k">"q"</span>: <span class="s">"aarzu"</span>, <span class="k">"key"</span>: <span class="s">"YOUR_API_KEY"</span>}
)
<span class="v">print</span>(r.status_code, len(r.content))</pre>
    <pre class="cp" data-sdk-code="js" hidden><span class="c">const</span> res = <span class="c">await</span> fetch(<span class="s">"/api/search?q=aarzu"</span>, {
  headers: { <span class="k">"x-api-key"</span>: <span class="s">"YOUR_API_KEY"</span> }
});
<span class="c">const</span> { results } = <span class="c">await</span> res.json();
console.log(results[0].title);</pre>
    <pre class="cp" data-sdk-code="curl" hidden><span class="c">curl</span> -L <span class="s">"/api/flac?q=ishq"</span> \
  -H <span class="s">"x-api-key: YOUR_API_KEY"</span> \
  -o track.flac</pre>
    <pre class="cp" data-sdk-code="tg" hidden><span class="c"># Pyrogram / Telethon Music Bot</span>
audio_url = f<span class="s">"{BASE_URL}/api/audio?q={query}&amp;key={API_KEY}"</span>
<span class="c">await</span> client.send_audio(chat_id, audio=audio_url)</pre>
  </div>
</div></section>

<section class="t-steps-sec"><div class="wrap">
  <h2>LIVE IN<span>three steps.</span></h2>
  <div class="t-steps-grid">
    <div class="t-step-item">
      <div class="t-step-ava">01</div>
      <h3>Create Account</h3>
      <div class="t-stars" aria-hidden="true">★ ★ ★ ★ ★</div>
      <p><span class="t-quote-mark">“</span>Sign up with email or Google in ten seconds—no credit card needed to start.<span class="t-quote-mark">”</span></p>
    </div>
    <div class="t-step-item">
      <div class="t-step-ava">02</div>
      <h3>Copy API Key</h3>
      <div class="t-stars" aria-hidden="true">★ ★ ★ ★ ★</div>
      <p><span class="t-quote-mark">“</span>Your personal key appears right on the dashboard with real-time quota meters.<span class="t-quote-mark">”</span></p>
    </div>
    <div class="t-step-item">
      <div class="t-step-ava">03</div>
      <h3>Call &amp; Stream</h3>
      <div class="t-stars" aria-hidden="true">★ ★ ★ ★ ★</div>
      <p><span class="t-quote-mark">“</span>Pass <code>?key=</code> or <code>x-api-key</code> header from any bot, backend, or browser app.<span class="t-quote-mark">”</span></p>
    </div>
  </div>
  <div class="t-steps-arrows" aria-hidden="true"><span>←</span><span>→</span></div>
</div></section>

<section class="t-ep-sec" id="pricing"><div class="wrap">
  <div class="t-sec-head reveal">
    <h2>PAID API <em>Plans &amp; Pricing.</em></h2>
    <a class="t-sec-tag" href="https://t.me/${esc(DEV)}" target="_blank" rel="noopener"><i class="t-sq"></i> TELEGRAM: @${esc(DEV)}</a>
  </div>
  ${pricingGrid(s, u)}
</div></section>

<section class="t-sub-sec"><div class="wrap t-sub-grid">
  <div class="t-sub-art"><img src="/img/contact-producer.jpg" alt="Music producer wearing white sunglasses"></div>
  <div class="t-sub-form">
    ${u ? `
      <h2>WELCOME BACK<span>${esc(u.name)}.</span></h2>
      <p>Your account is active. Open your dashboard to copy your API key, monitor quota, or test endpoints live.</p>
      <div class="t-purple-form">
        <a class="btn big" href="/dashboard">Open Dashboard</a>
        <a class="btn g big" href="/docs">Read API Docs</a>
      </div>
    ` : `
      <h2>GET YOUR KEY<span>start free today.</span></h2>
      <p>Sign up with Google or verify your email code to unlock your free API key (1 account per IP).</p>
      <form class="t-purple-form" id="quick-reg">
        <input id="qname" type="text" placeholder="NAME" autocomplete="name">
        <input id="qemail" type="email" placeholder="EMAIL" autocomplete="email" required>
        <input id="qpw" type="password" placeholder="PASSWORD (6+ CHARS)" autocomplete="new-password" required>
        <div id="qotp-box" class="qotp-box" hidden>
          <input id="qotp-code" type="text" inputmode="numeric" maxlength="6" placeholder="ENTER 6-DIGIT EMAIL CODE">
          <div class="row wrapr">
            <button class="btn big" id="qotp-go" type="button">Verify &amp; Finish</button>
            <button class="btn g s" id="qotp-resend" type="button">Resend Code</button>
          </div>
        </div>
        <div class="msg" id="qmsg" role="alert"></div>
        <button class="btn big" id="qsub" type="submit">Send Verification Code</button>
        <a class="btn g big t-gbtn-link" href="/login#google"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.8 9.1-9.3 0-.6-.1-1.1-.2-1.6H12z"/></svg> Continue with Google</a>
      </form>
    `}
  </div>
</div></section>
`, { user: u, active: 'home' }));
}));
app.get('/login', wrap(async (req, res) => {
  if (await me(req)) return res.redirect('/dashboard');
  const s = await getSet(), gid = (s.googleClientId || GID || '').trim(), G = !!gid;
  const gIcon = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="#4285F4" d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3z"/><path fill="#34A853" d="M12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 .9-3.4.9-2.6 0-4.9-1.8-5.7-4.2H3v2.6C4.6 19.7 8 22 12 22z"/><path fill="#FBBC05" d="M6.3 13.8c-.2-.6-.3-1.2-.3-1.8s.1-1.2.3-1.8V7.6H3C2.4 8.9 2 10.4 2 12s.4 3.1 1 4.4l3.3-2.6z"/><path fill="#EA4335" d="M12 5.9c1.5 0 2.8.5 3.9 1.5l2.9-2.9C17 2.9 14.7 2 12 2 8 2 4.6 4.3 3 7.6l3.3 2.6C7.1 7.7 9.4 5.9 12 5.9z"/></svg>`;
  res.send(page('Log in · Nazriya API', `<div class="lock"><div class="glass card"><h2 id="ttl">Welcome back</h2><p class="mu">Email login requires verification code · 1 account per IP.</p>
<div id="auth-fields"><div id="nm" hidden><label for="name">Name</label><input id="name" placeholder="Your name" autocomplete="name"></div><label for="email">Email</label><input id="email" type="email" autocomplete="email"><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password">
<button class="btn w mt" id="go">Log in</button></div>
<div id="otp-box" hidden><p class="mu small" id="otp-sub">Enter the 6-digit verification code sent to your email.</p><label for="otp-code">6-Digit Code</label><input id="otp-code" type="text" inputmode="numeric" maxlength="6" placeholder="123456" autocomplete="one-time-code">
<div class="row mt"><button class="btn grow" id="otp-go" type="button">Verify Code</button><button class="btn g s" id="otp-resend" type="button">Resend</button><button class="btn g s" id="otp-back" type="button">Back</button></div></div>
<div class="msg" id="msg" role="alert"></div>
<div class="or">or</div>${G ? `<div id="gbtn" class="gbtn"></div><a class="btn g w t-gbtn-mock" style="margin-top:10px" href="/auth/google/start">${gIcon}<span>Sign in via Google OAuth</span></a>` : `<button class="btn g w t-gbtn-mock" id="gbtn-setup" type="button">${gIcon}<span>Continue with Google</span></button>`}
<p class="mu sw"><span id="sw">New here?</span> <a href="#" id="tg">Create account</a></p></div></div>`,
    {
      head: G ? '<script src="https://accounts.google.com/gsi/client" async defer></script>' : '', script: `let reg=false,pending=null;const $=i=>document.getElementById(i);
const qp=new URLSearchParams(location.search).get('err');if(qp)$('msg').textContent=qp;
$('tg').onclick=e=>{e.preventDefault();reg=!reg;pending=null;$('otp-box').hidden=true;$('auth-fields').hidden=false;$('nm').hidden=!reg;$('ttl').textContent=reg?'Create account':'Welcome back';$('go').textContent=reg?'Send verification code':'Log in';$('sw').textContent=reg?'Have an account?':'New here?';$('tg').textContent=reg?'Log in':'Create account';$('pw').autocomplete=reg?'new-password':'current-password';$('msg').textContent=''};
async function post(u,b,btn){if(btn)btn.disabled=true;$('msg').textContent='';try{const r=await fetch(u,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});const j=await r.json();if(j.ok)return location='/dashboard';if(j.needVerify){pending={email:j.email,purpose:j.purpose};$('auth-fields').hidden=true;$('otp-box').hidden=false;$('otp-sub').textContent=j.msg||('Code sent to '+j.email);$('otp-code').value='';$('otp-code').focus()}else{$('msg').textContent=j.error||j.msg||'Something went wrong.'}}catch{$('msg').textContent='Network error, try again.'}if(btn)btn.disabled=false}
const go=()=>post(reg?'/auth/register':'/auth/login',{name:$('name').value,email:$('email').value,password:$('pw').value},$('go'));
$('go').onclick=go;$('email').onkeydown=e=>e.key==='Enter'&&$('pw').focus();$('pw').onkeydown=e=>e.key==='Enter'&&go();
$('otp-go').onclick=()=>pending&&post('/auth/verify-code',{email:pending.email,purpose:pending.purpose,code:$('otp-code').value},$('otp-go'));
$('otp-code').onkeydown=e=>e.key==='Enter'&&$('otp-go').click();
$('otp-resend').onclick=()=>pending&&post('/auth/resend-code',{email:pending.email,purpose:pending.purpose},$('otp-resend'));
$('otp-back').onclick=()=>{pending=null;$('otp-box').hidden=true;$('auth-fields').hidden=false;$('msg').textContent=''};
${G ? `window.onload=()=>{if(window.google){google.accounts.id.initialize({client_id:${JSON.stringify(gid)},callback:r=>post('/auth/google',{credential:r.credential})});google.accounts.id.renderButton($('gbtn'),{theme:'filled_black',shape:'pill',size:'large',width:320})}}` : `$('gbtn-setup').onclick=()=>{$('msg').textContent='Google Sign-Up requires Google Client ID in ${AP} > Settings.'};`}`
    }));
}));
app.get('/dashboard', wrap(async (req, res) => {
  const u = await me(req); if (!u) return res.redirect('/login');
  const keys = await Key.find({ $or: [{ user: u._id }, { email: u.email }] }).sort({ createdAt: -1 }).lean(), now = new Date(), B = `${req.protocol}://${req.get('host')}`;
  const pct = (used, l) => !l || l < 0 ? 0 : Math.min(100, ((used || 0) / l) * 100);
  const bar = (n, used, l) => `<div class="use"><div class="row"><span class="mu">${n}</span><span class="grow"></span><b>${used || 0} / ${!l || l < 0 ? '∞' : l}</b></div><div class="bar${pct(used, l) > 85 ? ' hot' : ''}"><i style="width:${pct(used, l)}%"></i></div></div>`;
  const mask = k => k.length > 12 ? k.slice(0, 5) + '•'.repeat(12) + k.slice(-4) : '•'.repeat(k.length);
  const cards = keys.map(k => {
    const exp = k.expiresAt && k.expiresAt < now, left = k.expiresAt ? Math.ceil((k.expiresAt - now) / 864e5) : null;
    return `<div class="glass card kc"><div class="row"><h3 class="grow" title="${esc(k.name)}">${esc(k.name || 'My API key')}</h3><button class="btn g s" data-rename="${k._id}" data-cur="${esc(k.name || 'My API key')}">Rename</button></div>
<div class="row tags"><span class="pill ${k.plan === 'free' ? 'ok' : 'v'}">${esc(k.plan)}</span><span class="pill ${k.active && !exp ? 'ok' : 'er'}">${!k.active ? 'disabled' : exp ? 'expired' : 'active'}</span></div>
<div class="keybox"><code data-full="${esc(k.key)}" data-mask="${esc(mask(k.key))}">${esc(mask(k.key))}</code><button class="btn g s" data-reveal aria-label="Show key">Show</button></div><button class="btn w" data-copy="${esc(k.key)}">Copy API key</button>
<p class="mu small">${left == null ? 'Never expires' : exp ? 'Expired ' + k.expiresAt.toISOString().slice(0, 10) : `${left} day${left === 1 ? '' : 's'} left (${k.expiresAt.toISOString().slice(0, 10)})`} · ${k.rpm || 30} requests/min</p>
${bar('Audio + FLAC', k.used?.audio, k.limits?.audio)}${bar('Video', k.used?.video, k.limits?.video)}${bar('Search + suggest, artist, trending', k.used?.search, k.limits?.search)}</div>`;
  }).join('');
  const s = await getSet();
  const notice = s.freeOff ? `<div class="glass card notice"><h3>Free API is turned off</h3><p class="mu">${esc(FREE_OFF())}</p></div>` : '';
  const tk = keys.find(k => k.active && !(k.expiresAt && k.expiresAt < now) && !(s.freeOff && isUserFree(k)));
  const tester = tk ? `<div class="glass card" id="tester" data-key="${esc(tk.key)}"><h3>Try it</h3><p class="mu">Runs a real request with <b>${esc(tk.name)}</b>. It counts toward your quota.</p>
<div class="row wrapr"><select aria-label="Endpoint"><option value="search">search</option><option value="audio">audio</option><option value="video">video</option><option value="flac">flac</option><option value="suggest">suggest</option><option value="artist">artist</option><option value="trending">trending</option><option value="terabox">terabox</option><option value="ig">ig</option></select><input class="grow" placeholder="Song name, e.g. aarzu" aria-label="Song name"><button class="btn">Run</button></div><div class="out"></div><pre hidden></pre>
<h3 class="mt">Your request</h3><pre class="cp">curl "${esc(B)}/api/search?q=aarzu" -H "x-api-key: ${esc(tk.key)}"</pre></div>` : '';
  res.send(page('Dashboard · Nazriya API', `<div class="wrap dash"><div class="hi"><h2>Hi, ${esc(u.name)}</h2><p class="mu">${esc(u.email)}</p></div>
${notice}<div class="dgrid"><div class="stack">${cards || '<div class="glass card"><h3>Create your API key</h3><p class="mu">Free plan, ready instantly.</p><label for="kn">Key name (optional)</label><input id="kn" maxlength="40" placeholder="e.g. My Music Bot"><button class="btn w" id="mk">Create free key</button><div class="msg" id="msg" role="alert"></div></div>'}</div>${tester}</div><div class="glass card"><h3>Need more requests?</h3><p class="mu">Paid API ke liye contact karo <a href="https://t.me/${esc(DEV)}">@${esc(DEV)}</a>. <a href="/docs">Read the docs</a> to see every endpoint.</p></div></div>`, { user: u, active: 'dash' }));
}));
app.get('/docs', wrap(async (req, res) => {
  const [u, s] = await Promise.all([me(req), getSet()]), B = `${req.protocol}://${req.get('host')}`;
  const code = (t) => `<pre class="cp">${t}</pre>`;
  const NOTE = 'Response is passed through exactly as the source returns it, so field names may be slightly different from this example.';
  const sec = (id, desc, example, resp) => `<div class="glass card" id="${id}"><h3><span class="pill ok">GET</span> /api/${id}</h3><p>${desc}</p>
<h4>Parameters</h4><div class="sc"><table><tr><th>Name</th><th>Required</th><th>Description</th></tr><tr><td><code>q</code></td><td>Yes</td><td>${id === 'search' ? 'Search text, e.g. song or artist name' : 'Song name (or artist + song name)'}</td></tr><tr><td><code>key</code></td><td>Yes</td><td>Your API key (or send it in the <code>x-api-key</code> header)</td></tr></table></div>
<h4>Request</h4>${code(example)}<h4>Response <span class="pill ok">200</span></h4>${code(resp)}<p class="mu small">${NOTE}</p>
<h4>Code</h4>${code(`<b>JavaScript</b>\nconst r = await fetch("${B}/api/${id}?q=aarzu", { headers: { "x-api-key": "YOUR_KEY" } });\nconst data = await r.json();\n\n<b>Python</b>\nimport requests\ndata = requests.get("${B}/api/${id}", params={"q": "aarzu", "key": "YOUR_KEY"}).json()`)}</div>`;
  res.send(page('Docs · Nazriya API', `<div class="wrap docs"><h1>API docs</h1><p class="l">Three endpoints, one key. Base URL: <code>${esc(B)}</code></p>
<div class="glass card toc"><a href="#auth">Authentication</a><a href="#search">Search</a><a href="#audio">Audio</a><a href="#video">Video</a><a href="#limits">Limits</a><a href="#paid-api">Paid API &amp; Pricing</a><a href="#errors">Errors</a><a href="/redocs">All endpoints →</a></div>
<div class="glass card" id="auth"><h3>Authentication</h3><p>Create a free key in your <a href="/dashboard">dashboard</a>. Send it with every request, in one of two ways:</p>
<div class="sc"><table><tr><th>Method</th><th>Example</th></tr><tr><td>Query parameter</td><td><code>?key=YOUR_KEY</code></td></tr><tr><td>Header</td><td><code>x-api-key: YOUR_KEY</code></td></tr></table></div><p class="mu small">Browser apps can call the API directly; CORS is enabled.</p></div>
${sec('search', 'Finds songs by name and returns the matching results. Use it to show a list to your users.', `GET ${B}/api/search?q=aarzu&amp;key=YOUR_KEY`, `{\n  "success": true,\n  "results": [\n    {\n      "title": "Aarzu",\n      "id": "VIDEO_ID",\n      "duration": "3:45",\n      "thumbnail": "https://...",\n      "url": "https://..."\n    }\n  ]\n}`)}
${sec('audio', 'Returns the playable audio for a song. Use it for audio players and music bots. Seeking (HTTP Range) is supported.', `GET ${B}/api/audio?q=aarzu&amp;key=YOUR_KEY`, `{\n  "success": true,\n  "title": "Aarzu",\n  "duration": "3:45",\n  "audio": "https://.../audio-link"\n}`)}
${sec('video', 'Returns the playable video for a song. Use it for video players and video chat bots. Seeking (HTTP Range) is supported.', `GET ${B}/api/video?q=aarzu&amp;key=YOUR_KEY`, `{\n  "success": true,\n  "title": "Aarzu",\n  "duration": "3:45",\n  "video": "https://.../video-link"\n}`)}
<div class="glass card" id="limits"><h3>Free plan limits</h3><div class="sc"><table><tr><th>Audio</th><th>Video</th><th>Search</th><th>Valid for</th><th>Rate</th></tr><tr><td>${s.freeAudio}</td><td>${s.freeVideo}</td><td>${s.freeSearch}</td><td>${s.freeDays} days</td><td>${s.defaultRpm}/min</td></tr></table></div><p class="mu small">Failed requests are not counted against your quota. Seeking inside a song you already played is free. Need more? Contact <a href="https://t.me/${esc(DEV)}">@${esc(DEV)}</a> for the paid plan.</p></div>
${paidBanner()}
<div class="glass card" id="errors"><h3>Errors</h3><div class="sc"><table><tr><th>Code</th><th>Meaning</th></tr><tr><td>400</td><td>Missing <code>q</code></td></tr><tr><td>401</td><td>Missing or invalid key</td></tr><tr><td>403</td><td>Key expired or disabled</td></tr><tr><td>429</td><td>Quota finished or rate limit hit</td></tr><tr><td>502 / 503</td><td>Source error or endpoint disabled</td></tr></table></div>${code(`{ "success": false, "error": "Invalid API key. Contact @${esc(DEV)} for key." }`)}</div></div>`, { user: u, active: 'docs' }));
}));

/* ── /openapi.json: machine-readable spec (Postman import) ── */
const openapi = (B, s) => {
  const P = {
    q: (d, ex) => ({ name: 'q', in: 'query', required: true, description: d, schema: { type: 'string', maxLength: 200 }, example: ex }),
    hl: { name: 'hl', in: 'query', required: false, description: 'Language code for suggestions, e.g. `en`, `hi`.', schema: { type: 'string', default: 'en' }, example: 'en' },
    name: { name: 'name', in: 'query', required: true, description: 'Artist name.', schema: { type: 'string', maxLength: 200 }, example: 'arijit singh' },
    n: { name: 'n', in: 'query', required: false, description: 'How many songs to return (1–100).', schema: { type: 'integer', minimum: 1, maximum: 100 }, example: 20 },
    url: (d, ex) => ({ name: 'url', in: 'query', required: true, description: d, schema: { type: 'string', maxLength: 800 }, example: ex })
  };
  const err = d => ({ description: d, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });
  const ERR = { 400: err('Missing required parameter'), 401: err('Missing or invalid API key'), 403: err('Key expired or disabled'), 429: err('Quota finished or rate limit hit'), 502: err('Upstream source error'), 503: err('Endpoint disabled or maintenance') };
  const json = (ex) => ({ 'application/json': { schema: { type: 'object', additionalProperties: true }, example: ex } });
  const media = (type, ex) => ({ ...json(ex), [type]: { schema: { type: 'string', format: 'binary' } } });
  const op = (tag, summary, desc, bucket, params, content, extra = '') => ({
    get: {
      tags: [tag], summary, operationId: summary.toLowerCase().replace(/\W+/g, '_'),
      description: `${desc}\n\n**Quota:** counts against your **${bucket}** limit.${extra}\n\n_Response is passed through exactly as the source returns it, so field names may differ slightly from the example._`,
      parameters: params, responses: { 200: { description: 'OK', content }, ...ERR }
    }
  });
  const rangeNote = '\n\n**Seeking:** HTTP `Range` requests are supported. Seeking inside a track you already played (within 30 min) is free.';
  return {
    openapi: '3.0.3',
    info: { title: 'Nazriya Music API', version: '2.2.0', description: `One key, nine endpoints. Get a free key on the [dashboard](${B}/dashboard).\n\n## Authentication\nSend your key as \`?key=YOUR_KEY\` or as the \`x-api-key\` header. CORS is enabled, so browser apps can call the API directly.\n\n## Quota buckets\n| Bucket | Endpoints | Free plan |\n|---|---|---|\n| Audio | \`/api/audio\`, \`/api/flac\` | ${s.freeAudio} |\n| Video | \`/api/video\` | ${s.freeVideo} |\n| Search | \`/api/search\`, \`/api/suggest\`, \`/api/artist\`, \`/api/trending\`, \`/api/terabox\`, \`/api/ig\` | ${s.freeSearch} |\n\nFree keys are valid ${s.freeDays} days. Rate limit: ${s.defaultRpm} requests/min per key. Failed requests are not counted. Need more? Contact [@${DEV}](https://t.me/${DEV}).\n\n## Errors\nEvery error looks like \`{ "success": false, "error": "..." }\`.`, contact: { name: '@' + DEV, url: 'https://t.me/' + DEV } },
    servers: [{ url: B }],
    security: [{ ApiKeyHeader: [] }, { ApiKeyQuery: [] }],
    tags: [{ name: 'Core', description: 'Original endpoints (same as /docs).' }, { name: 'New', description: 'FLAC, suggestions, artist, trending.' }, { name: 'Downloader', description: 'Terabox and Instagram downloaders.' }],
    paths: {
      '/api/search': op('Core', 'Search', 'Finds songs by name and returns the matching results. Use it to show a list to your users.', 'Search', [P.q('Search text, e.g. song or artist name.', 'aarzu')],
        json({ success: true, results: [{ title: 'Aarzu', id: 'VIDEO_ID', duration: '3:45', thumbnail: 'https://...', url: 'https://...' }] })),
      '/api/audio': op('Core', 'Audio', 'Returns the playable audio for a song. Use it for audio players and music bots.', 'Audio', [P.q('Song name (or artist + song name).', 'aarzu')],
        media('audio/*', { success: true, title: 'Aarzu', duration: '3:45', audio: 'https://.../audio-link' }), rangeNote),
      '/api/video': op('Core', 'Video', 'Returns the playable video for a song. Use it for video players and video chat bots.', 'Video', [P.q('Song name (or artist + song name).', 'aarzu')],
        media('video/*', { success: true, title: 'Aarzu', duration: '3:45', video: 'https://.../video-link' }), rangeNote),
      '/api/flac': op('New', 'FLAC', 'Returns the song in lossless FLAC quality. Same usage as `/api/audio`, bigger file, better sound.', 'Audio', [P.q('Song name (or artist + song name).', 'Ishq')],
        media('audio/flac', { success: true, title: 'Ishq', flac: 'https://.../flac-link' }), rangeNote),
      '/api/suggest': op('New', 'Suggest', 'Autocomplete suggestions while the user is typing. Use it for a search box dropdown.', 'Search', [P.q('Partial text the user typed.', 'arijit'), P.hl],
        json({ success: true, suggestions: ['arijit singh', 'arijit singh songs', '...'] })),
      '/api/artist': op('New', 'Artist', 'Artist details and their songs.', 'Search', [P.name],
        json({ success: true, artist: { name: 'Arijit Singh', thumbnail: 'https://...' }, songs: [{ title: '...', id: 'VIDEO_ID' }] })),
      '/api/trending': op('New', 'Trending', 'Currently trending songs.', 'Search', [P.n],
        json({ success: true, results: [{ title: '...', id: 'VIDEO_ID', duration: '3:45', thumbnail: 'https://...' }] })),
      '/api/terabox': op('Downloader', 'Terabox', 'Resolves a Terabox share link into direct download links, filename, size and thumbnail.', 'Search', [P.url('Terabox share URL.', 'https://terabox.com/s/1example')],
        json({ success: true, title: 'video.mp4', size: '45.20 MB', thumbnail: 'https://...', download_url: 'https://...', files: [{ filename: 'video.mp4', size_formatted: '45.20 MB', download_url: 'https://...' }] })),
      '/api/ig': op('Downloader', 'Instagram', 'Downloads public Instagram Reels, Posts, Carousels, and IGTV videos.', 'Search', [P.url('Instagram Reel or Post URL.', 'https://www.instagram.com/reel/example/')],
        json({ success: true, type: 'video', shortcode: 'example', author: 'username', thumbnail: 'https://...', download_url: 'https://...', media: [{ type: 'video', url: 'https://...', thumbnail: 'https://...' }] }))
    },
    components: {
      securitySchemes: { ApiKeyHeader: { type: 'apiKey', in: 'header', name: 'x-api-key' }, ApiKeyQuery: { type: 'apiKey', in: 'query', name: 'key' } },
      schemas: { Error: { type: 'object', properties: { success: { type: 'boolean', example: false }, error: { type: 'string', example: `Invalid API key. Contact @${DEV} for key.` } } } }
    }
  };
};
app.get('/openapi.json', wrap(async (req, res) => { res.set('Access-Control-Allow-Origin', '*').json(openapi(`${req.protocol}://${req.get('host')}`, await getSet())); }));
// /redocs: simple list of ALL endpoints (old + new), sirf kaam ki cheez
const ALL_EPS = [
  ['search', 'Song search karo, results list milegi.', [['q', 'Haan', 'Song / artist ka naam']], 'q=aarzu'],
  ['audio', 'Song ka audio stream. Seeking supported.', [['q', 'Haan', 'Song ka naam']], 'q=aarzu'],
  ['video', 'Song ka video stream. Seeking supported.', [['q', 'Haan', 'Song ka naam']], 'q=aarzu'],
  ['flac', 'Song lossless FLAC quality me. Seeking supported.', [['q', 'Haan', 'Song ka naam']], 'q=Ishq'],
  ['suggest', 'Type karte waqt search suggestions.', [['q', 'Haan', 'Jo text type kiya'], ['hl', 'Nahi', 'Language, default en']], 'q=arijit&hl=en'],
  ['artist', 'Artist ki info aur uske songs.', [['name', 'Haan', 'Artist ka naam']], 'name=arijit+singh'],
  ['trending', 'Abhi trending songs.', [['n', 'Nahi', 'Kitne songs (1–100)']], 'n=20'],
  ['terabox', 'Terabox link ko direct stream/download karta hai (default). Folder ke liye ?index=N, metadata ke liye ?info=1, ya ?zip=1 use karo.', [['url', 'Haan', 'Terabox share URL (ya ?terabox=...)'], ['index', 'Nahi', 'Folder me se file index (0, 1, ...)'], ['info', 'Nahi', '1 = sirf JSON metadata'], ['zip', 'Nahi', '1 = sabhi files .zip me download']], 'url=https://terabox.com/s/1example'],
  ['ig', 'Instagram Reel, Post aur Carousel downloader API.', [['url', 'Haan', 'Instagram Reel / Post URL']], 'url=https://www.instagram.com/reel/example/']
];
app.get('/redocs', wrap(async (req, res) => {
  const [u, s] = await Promise.all([me(req), getSet()]), B = `${req.protocol}://${req.get('host')}`;
  const KEY = 'YOUR_KEY';
  const card = ([ep, desc, params, ex]) => `<div class="glass card" id="${ep}"><h3><span class="pill ok">GET</span> /api/${ep}</h3><p>${esc(desc)}</p>
<div class="sc"><table><tr><th>Param</th><th>Zaroori</th><th>Kya hai</th></tr>${params.map(([n, r, d]) => `<tr><td><code>${n}</code></td><td>${r}</td><td>${esc(d)}</td></tr>`).join('')}</table></div>
<pre class="cp">${esc(`${B}/api/${ep}?${ex}&key=${KEY}`)}</pre></div>`;
  res.send(page('Redocs · Nazriya API', `<div class="wrap docs"><h1>All endpoints</h1><p class="l">Base URL: <code>${esc(B)}</code> · <code>YOUR_KEY</code> ki jagah apni key daalo.</p>
<div class="glass card toc">${ALL_EPS.map(e => `<a href="#${e[0]}">${e[0]}</a>`).join('')}<a href="#paid-api">Paid API &amp; Price</a></div>
${paidBanner()}
${ALL_EPS.map(card).join('\n')}
<div class="mt"><h2>Paid API Plans</h2><p class="mu">Instant activation on Telegram: <a href="https://t.me/${esc(DEV)}" target="_blank" rel="noopener">@${esc(DEV)}</a></p><div class="mt">${pricingGrid(s, u)}</div></div>
</div>`, { user: u, active: 'redocs' }));
}));
app.get('/pricing', wrap(async (req, res) => {
  const [u, s] = await Promise.all([me(req), getSet()]);
  res.send(page('Pricing · Nazriya API', `<div class="wrap docs"><h1>Paid API &amp; Pricing</h1><p class="l">Start free, upgrade anytime for high-speed music streams, lossless FLAC, Terabox &amp; IG downloaders. DM <a href="https://t.me/${esc(DEV)}" target="_blank" rel="noopener"><b>@${esc(DEV)}</b></a> on Telegram to buy or get a custom plan.</p>
${pricingGrid(s, u)}
<div class="mt">${paidBanner()}</div></div>`, { user: u, active: 'pricing' }));
}));
app.use((req, res) => req.accepts('html') ? res.status(404).send(page('Not found · Nazriya API', '<div class="lock"><div class="glass card"><h2>Page not found</h2><p class="mu">This link is wrong or the page moved.</p><a class="btn w" href="/">Go home</a></div></div>')) : res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => { console.error(err); if (res.headersSent) return res.destroy(); res.status(500).json({ error: 'Server error' }); });
mongoose.connect(MONGO_URI, { dbName: cfg.DB_NAME || 'musicapi', maxPoolSize: 30, minPoolSize: 5, serverSelectionTimeoutMS: 5000 }).then(() => app.listen(PORT, () => console.log(`Running on http://localhost:${PORT}  ·  admin: http://localhost:${PORT}${AP}`))).catch(e => { console.error('Mongo error:', e.message); process.exit(1); });
process.on('SIGTERM', () => { flush(); setTimeout(() => process.exit(0), 500); });
