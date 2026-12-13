// Upstream proxy + native Terabox & Instagram downloaders with HTTP Range & RAM caching.
const { Readable } = require('stream');

const EP = {
  audio:    { path: '/song/audio', bucket: 'audio',  params: ['q'],       need: 'q' },
  video:    { path: '/song/video', bucket: 'video',  params: ['q'],       need: 'q' },
  search:   { path: '/search',     bucket: 'search', params: ['q'],       need: 'q' },
  flac:     { path: '/song/flac',  bucket: 'audio',  params: ['q'],       need: 'q' },    // lossless audio, counts as audio
  suggest:  { path: '/suggest',    bucket: 'search', params: ['q', 'hl'], need: 'q' },    // search suggestions
  artist:   { path: '/artist',     bucket: 'search', params: ['name'],    need: 'name' }, // artist info + songs
  trending: { path: '/trending',   bucket: 'search', params: ['n'],       need: null },   // trending songs, n optional
  terabox:  { path: '/terabox',    bucket: 'terabox', params: ['url', 'terabox', 'index', 'stream', 'info', 'json', 'zip'], need: null, custom: true }, // Terabox downloader
  ig:       { path: '/ig',         bucket: 'ig',      params: ['url', 'stream', 'index', 'info', 'json', 'zip'], need: 'url', custom: true }, // Instagram downloader
  spotify:  { path: '/spotify',    bucket: 'audio',   params: ['url', 'q', 'info', 'json'], need: null, custom: true } // Spotify link / song -> audio stream
};

const CACHE_TTL = 60 * 60 * 1000;
const CACHE_MAX = 400 * 1024 * 1024;
const SINGLE_MAX = 60 * 1024 * 1024;
const JSON_TTL = 30 * 60 * 1000;
const JSON_MAX = 2500;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const cache = new Map();
let cacheBytes = 0;
const jcache = new Map();
const inflight = new Map();

setInterval(() => {
  const n = Date.now();
  for (const [k, v] of cache) if (v.exp < n) drop(k);
  for (const [k, v] of jcache) if (v.exp < n) jcache.delete(k);
}, 60000).unref();

function drop(k) {
  const v = cache.get(k);
  if (v) { cacheBytes -= v.buf.length; cache.delete(k); }
}

function put(k, v) {
  if (v.buf.length > SINGLE_MAX) return;
  if (cache.has(k)) drop(k);
  while (cacheBytes + v.buf.length > CACHE_MAX && cache.size) drop(cache.keys().next().value);
  cache.set(k, v);
  cacheBytes += v.buf.length;
}

function putJson(k, v) {
  if (jcache.has(k)) jcache.delete(k);
  while (jcache.size >= JSON_MAX) jcache.delete(jcache.keys().next().value);
  jcache.set(k, v);
}

function parseRange(h, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(h || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'full';
  let start, end;
  if (m[1] === '') { const n = +m[2]; if (!n) return null; start = Math.max(0, size - n); end = size - 1; }
  else { start = +m[1]; end = m[2] === '' ? size - 1 : Math.min(+m[2], size - 1); }
  return start > end || start >= size ? null : { start, end };
}

function open(base, ep, qs, range, ac) {
  const ms = ep === 'video' || ep === 'flac' ? 90000 : 45000;
  const t = setTimeout(() => ac.abort(), ms);
  const headers = { 'User-Agent': UA, Connection: 'keep-alive' };
  return fetch(base + EP[ep].path + (qs ? '?' + qs : ''), { headers, signal: ac.signal }).finally(() => clearTimeout(t));
}

const isText = t => /json|text|xml|javascript/i.test(t);
const cancel = r => { try { r?.body?.cancel().catch(() => {}); } catch {} };

async function send(r, req, res, cacheKey, ac) {
  const type = r.headers.get('content-type') || 'application/json', range = req.get('range');
  const buffered = async () => Buffer.from(await r.arrayBuffer());

  if (r.status >= 400 || isText(type)) {
    const b = await buffered();
    if (r.status === 200 && b.length <= 2 * 1024 * 1024) putJson(cacheKey, { buf: b, type, exp: Date.now() + JSON_TTL });
    res.set('X-Cache', 'MISS');
    res.status(r.status).type(type).send(b);
    return r.status;
  }

  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const common = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=300', 'X-Cache': 'MISS' };
  const enc = r.headers.get('content-encoding'), len = r.headers.get('content-length');
  const raw = !enc || enc === 'identity';

  const stream = (status, teeCache) => {
    const h = { ...common };
    if (raw && len) h['Content-Length'] = len;
    const cr = r.headers.get('content-range');
    if (cr && status === 206) h['Content-Range'] = cr;
    res.writeHead(status, h);

    const nodeStream = Readable.fromWeb(r.body);
    const lenNum = raw && len ? parseInt(len, 10) : 0;
    const shouldTee = teeCache && status === 200 && (!lenNum || lenNum <= SINGLE_MAX);
    const chunks = shouldTee ? [] : null;
    let total = 0;

    if (shouldTee) {
      nodeStream.on('data', chunk => {
        total += chunk.length;
        if (total <= SINGLE_MAX) chunks.push(chunk);
        else chunks.length = 0;
      });
      nodeStream.on('end', () => {
        if (chunks.length && total > 0 && total <= SINGLE_MAX) {
          put(cacheKey, { buf: Buffer.concat(chunks, total), type, exp: Date.now() + CACHE_TTL });
        }
      });
    }
    nodeStream.on('error', () => res.destroy()).pipe(res);
    return status;
  };

  if (r.status === 206) return stream(206, false);
  if (!range || String(range).trim() === 'bytes=0-') return stream(200, true);

  let c = cache.get(cacheKey);
  if (!c) {
    const buf = await buffered();
    c = { buf, type, exp: Date.now() + CACHE_TTL };
    put(cacheKey, c);
  }
  return slice(c, range, res);
}

function slice(c, range, res) {
  const size = c.buf.length;
  const common = { 'Content-Type': c.type, 'Accept-Ranges': 'bytes', 'X-Cache': 'HIT', 'Cache-Control': 'private, max-age=300' };
  if (!range) { res.writeHead(200, { ...common, 'Content-Length': size }); res.end(c.buf); return 200; }
  const p = parseRange(range, size);
  if (p === null) { res.writeHead(416, { ...common, 'Content-Range': `bytes */${size}` }); res.end(); return 416; }
  if (p === 'full') { res.writeHead(200, { ...common, 'Content-Length': size }); res.end(c.buf); return 200; }
  res.writeHead(206, { ...common, 'Content-Range': `bytes ${p.start}-${p.end}/${size}`, 'Content-Length': p.end - p.start + 1 });
  res.end(c.buf.subarray(p.start, p.end + 1));
  return 206;
}

const cached = k => {
  const m = cache.get(k);
  if (m && m.exp > Date.now()) return m;
  const j = jcache.get(k);
  if (j && j.exp > Date.now()) return j;
  return null;
};

const fmtSize = b => {
  const n = Number(b) || 0;
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
};

async function fetchWithTimeout(url, opts = {}, ms = 15000) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ac.signal }); }
  finally { clearTimeout(t); }
}

const TB_AJAX = 'https://teraboxdownloaders.com/wp-admin/admin-ajax.php';
const TB_REF = 'https://teraboxdownloaders.com/';
let tbNonce = 'b200d3992b';

async function refreshTbNonce() {
  try {
    const r = await fetchWithTimeout(TB_REF, { headers: { 'User-Agent': UA } }, 15000);
    const html = await r.text();
    const m = /"nonce"\s*:\s*"([a-f0-9]+)"/.exec(html);
    if (m) tbNonce = m[1];
  } catch {}
  return tbNonce;
}
setInterval(() => refreshTbNonce(), 600000).unref();

const VIDEO_EXTS = new Set(['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'm4v', '3gp']);
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'flac', 'wav', 'ogg', 'opus', 'aac']);
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'tiff']);
const MIME_MAP = {
  mp4: 'video/mp4', mkv: 'video/x-matroska', mov: 'video/quicktime', avi: 'video/x-msvideo', webm: 'video/webm', flv: 'video/x-flv', m4v: 'video/x-m4v', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', flac: 'audio/flac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/opus', aac: 'audio/aac',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon', tiff: 'image/tiff',
  pdf: 'application/pdf', zip: 'application/zip', rar: 'application/x-rar-compressed', '7z': 'application/x-7z-compressed'
};
const getExt = fn => (String(fn || '').includes('.') ? String(fn).split('.').pop().toLowerCase() : '');
const smartMime = (fn, fallback = 'application/octet-stream') => MIME_MAP[getExt(fn)] || fallback;
const isInline = fn => { const e = getExt(fn); return VIDEO_EXTS.has(e) || AUDIO_EXTS.has(e) || IMAGE_EXTS.has(e) || e === 'pdf'; };
function safeName(fname, url = '') {
  let s = String(fname || 'file').replace(/[\\/:*?"<>|]/g, '_').trim() || 'file';
  if (!/\.\w{2,5}$/.test(s)) {
    const m = /\.(\w{2,5})(?:\?|$)/.exec(String(url || ''));
    s += '.' + (m ? m[1] : 'bin');
  }
  return s;
}

const CRC_T = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();
const crc32 = buf => { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function buildZip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nb = Buffer.from(name, 'utf8'), c = crc32(data), sz = data.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt32LE(c, 14); lh.writeUInt32LE(sz, 18); lh.writeUInt32LE(sz, 22); lh.writeUInt16LE(nb.length, 26);
    parts.push(lh, nb, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt32LE(c, 16); ch.writeUInt32LE(sz, 20); ch.writeUInt32LE(sz, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nb);
    offset += 30 + nb.length + sz;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, eocd]);
}

const tbCache = new Map();
async function fetchTbAjaxFiles(rawUrl) {
  const hit = tbCache.get(rawUrl);
  if (hit && hit.exp > Date.now()) return hit.files;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetchWithTimeout(TB_AJAX, {
        method: 'POST',
        headers: { 'User-Agent': UA, Referer: TB_REF, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ action: 'terabox_fetch', nonce: tbNonce, url: rawUrl })
      }, 30000);
      const j = await r.json().catch(() => null);
      if (j?.success && Array.isArray(j.data?.files) && j.data.files.length) {
        tbCache.set(rawUrl, { files: j.data.files, exp: Date.now() + 600000 });
        return j.data.files;
      }
      await refreshTbNonce();
    } catch {}
  }
  return null;
}

const TB_HOSTS = /terabox|1024terabox|teraboxapp|teraboxlink|terasharelink|1024tera|teraboxcdn|nephobox|mirrobox|freeterabox|4funbox|tibibox|momerybox/i;
function parseSurl(raw) {
  try {
    const u = new URL(raw);
    if (!TB_HOSTS.test(u.hostname)) return null;
    const q = u.searchParams.get('surl');
    if (q) return q.replace(/^1/, '');
    const m = /\/s\/1?([A-Za-z0-9_-]+)/.exec(u.pathname);
    return m ? m[1] : null;
  } catch { return null; }
}

async function resolveTeraboxFiles(rawUrl, s) {
  if (s?.teraboxUpstream) {
    try {
      const r = await fetchWithTimeout(s.teraboxUpstream.replace(/\/+$/, '') + '?url=' + encodeURIComponent(rawUrl), { headers: { 'User-Agent': UA } }, 20000);
      if (r.ok) {
        const j = await r.json().catch(() => null);
        if (j && (j.download_url || j.dlink || j.files || j.list)) return { status: 200, custom: { success: true, ...j } };
      }
    } catch {}
  }
  if (!parseSurl(rawUrl)) return { status: 400, error: 'Invalid Terabox share URL. Example: https://terabox.com/s/1xxxx' };

  const ajaxFiles = await fetchTbAjaxFiles(rawUrl);
  if (ajaxFiles && ajaxFiles.length) {
    const files = ajaxFiles.map((f, i) => {
      const dl = f.download_url || f.dlink || '';
      const fn = safeName(f.name || f.filename || 'file', dl);
      return {
        index: i, name: fn, filename: fn,
        size: f.size || '0 B', size_formatted: typeof f.size === 'number' ? fmtSize(f.size) : String(f.size || '0 B'),
        type: smartMime(fn), inline: isInline(fn),
        download_url: dl,
        stream: `/api/terabox?url=${encodeURIComponent(rawUrl)}&stream=1&index=${i}`
      };
    });
    return { status: 200, files };
  }

  // Fallback: 1024terabox direct shorturlinfo
  const surl = parseSurl(rawUrl), shorturl = '1' + surl;
  const infoUrl = `https://www.1024terabox.com/api/shorturlinfo?app_id=250528&shorturl=${encodeURIComponent(shorturl)}&root=1`;
  const [pageRes, fastInfoRes] = await Promise.all([
    fetchWithTimeout(`https://www.1024terabox.com/sharing/link?surl=${encodeURIComponent(surl)}`, { headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' } }, 8000).catch(() => null),
    fetchWithTimeout(infoUrl, { headers: { 'User-Agent': UA, Referer: `https://www.1024terabox.com/sharing/link?surl=${surl}` } }, 8000).catch(() => null)
  ]);
  const html = pageRes ? await pageRes.text().catch(() => '') : '';
  const jsToken = (/fn%28%22([A-F0-9]+)%22%29/i.exec(html) || /"jsToken"\s*:\s*"([^"]+)"/.exec(html) || [])[1] || '';
  const dpLogid = (/"dp-logid"\s*:\s*"([^"]+)"/.exec(html) || [])[1] || '';
  const setCookie = pageRes?.headers.get('set-cookie') || '';

  let info = fastInfoRes ? await fastInfoRes.json().catch(() => null) : null;
  if ((!info || info.errno !== 0) && jsToken) {
    const infoRes = await fetchWithTimeout(`${infoUrl}&jsToken=${encodeURIComponent(jsToken)}`, {
      headers: { 'User-Agent': UA, Referer: `https://www.1024terabox.com/sharing/link?surl=${surl}`, ...(setCookie ? { Cookie: setCookie } : {}) }
    }, 8000).catch(() => null);
    if (infoRes) info = await infoRes.json().catch(() => null);
  }
  if (!info || info.errno !== 0 || !Array.isArray(info.list) || !info.list.length) {
    return { status: 404, error: info?.show_msg || 'Could not resolve Terabox link (link expired, private, or invalid).' };
  }
  let rawFiles = info.list;
  if (!rawFiles[0].dlink && info.sign && info.timestamp && info.shareid && info.uk) {
    const fids = JSON.stringify(rawFiles.map(f => f.fs_id));
    const dlUrl = `https://www.1024terabox.com/share/download?app_id=250528&web=1&channel=dubox&clienttype=0&jsToken=${encodeURIComponent(jsToken)}&dp-logid=${encodeURIComponent(dpLogid)}&shareid=${info.shareid}&sign=${info.sign}&timestamp=${info.timestamp}&fid_list=${encodeURIComponent(fids)}&uk=${info.uk}`;
    const dlRes = await fetchWithTimeout(dlUrl, { headers: { 'User-Agent': UA, Referer: `https://www.1024terabox.com/sharing/link?surl=${surl}`, ...(setCookie ? { Cookie: setCookie } : {}) } }, 8000).catch(() => null);
    const dlJson = dlRes ? await dlRes.json().catch(() => null) : null;
    if (dlJson?.list?.length) rawFiles = rawFiles.map((f, i) => ({ ...f, dlink: dlJson.list[i]?.dlink || f.dlink }));
  }
  const files = await Promise.all(rawFiles.map(async (f, i) => {
    let direct = f.dlink || '';
    if (direct) {
      try {
        const r = await fetchWithTimeout(direct, { method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': UA } }, 2500);
        const loc = r.headers.get('location');
        if (loc) direct = loc;
      } catch {}
    }
    const fn = safeName(f.server_filename || 'file', direct);
    return {
      index: i, fs_id: f.fs_id, name: fn, filename: fn,
      size: Number(f.size) || 0, size_formatted: fmtSize(f.size),
      type: smartMime(fn), inline: isInline(fn),
      thumbnail: f.thumbs?.url3 || f.thumbs?.url2 || f.thumbs?.url1 || null,
      dlink: f.dlink || null, download_url: direct || f.dlink || null,
      stream: `/api/terabox?url=${encodeURIComponent(rawUrl)}&stream=1&index=${i}`
    };
  }));
  return { status: 200, files };
}

async function handleTerabox(o, s, cacheKey, res, req) {
  const rawUrl = o.url || o.terabox || '';
  if (!rawUrl) {
    const b = Buffer.from(JSON.stringify({ success: false, error: 'Missing ?url= or ?terabox= param.' }));
    res.status(400).type('application/json').send(b); return 400;
  }
  const resolved = await resolveTeraboxFiles(rawUrl, s);
  if (resolved.custom) {
    const b = Buffer.from(JSON.stringify(resolved.custom));
    putJson(cacheKey, { buf: b, type: 'application/json; charset=utf-8', exp: Date.now() + JSON_TTL });
    res.set('X-Cache', 'MISS').status(200).type('application/json').send(b); return 200;
  }
  if (resolved.error || !resolved.files?.length) {
    const st = resolved.status || 502;
    res.status(st).type('application/json').send(Buffer.from(JSON.stringify({ success: false, error: resolved.error || 'Could not fetch Terabox files.' })));
    return st;
  }
  const files = resolved.files;

  if (o.zip === '1' || o.zip === 'true') {
    const zipEntries = [];
    for (const f of files) {
      if (!f.download_url) continue;
      try {
        const up = await fetchWithTimeout(f.download_url, { headers: { 'User-Agent': UA, Referer: TB_REF } }, 90000);
        if (up.ok) zipEntries.push({ name: f.name, data: Buffer.from(await up.arrayBuffer()) });
      } catch {}
    }
    if (!zipEntries.length) { res.status(502).json({ success: false, error: 'Could not download files for zip.' }); return 502; }
    const zbuf = buildZip(zipEntries);
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="terabox_files.zip"', 'Content-Length': zbuf.length });
    res.status(200).send(zbuf);
    return 200;
  }

  if (o.info === '1' || o.info === 'true' || o.json === '1') {
    const body = { ok: true, success: true, count: files.length, title: files[0].name, size: files[0].size_formatted, thumbnail: files[0].thumbnail || null, download_url: files[0].download_url, files };
    const buf = Buffer.from(JSON.stringify(body));
    putJson(cacheKey, { buf, type: 'application/json; charset=utf-8', exp: Date.now() + JSON_TTL });
    res.set('X-Cache', 'MISS').status(200).type('application/json').send(buf);
    return 200;
  }

  if (files.length > 1 && o.index == null && o.stream !== '1' && o.stream !== 'true') {
    const body = { ok: true, success: true, message: 'Multiple files. Pass ?index=N to stream one, or ?zip=1 for all.', count: files.length, files };
    const buf = Buffer.from(JSON.stringify(body));
    putJson(cacheKey, { buf, type: 'application/json; charset=utf-8', exp: Date.now() + JSON_TTL });
    res.set('X-Cache', 'MISS').status(200).type('application/json').send(buf);
    return 200;
  }

  const idx = Math.min(files.length - 1, Math.max(0, parseInt(o.index || '0', 10) || 0));
  const chosen = files[idx];
  if (!chosen?.download_url) { res.status(502).json({ success: false, error: 'No download URL.' }); return 502; }
  const hdrs = { 'User-Agent': UA, Referer: TB_REF };
  const range = req?.get?.('range');
  if (range) hdrs.Range = range;
  const up = await fetchWithTimeout(chosen.download_url, { headers: hdrs }, 120000);
  const ct = smartMime(chosen.name, up.headers.get('content-type') || 'application/octet-stream');
  const cl = up.headers.get('content-length');
  const cr = up.headers.get('content-range');
  const disp = isInline(chosen.name) ? 'inline' : 'attachment';
  const outH = { 'Content-Type': ct, 'Content-Disposition': `${disp}; filename="${chosen.name}"`, 'Accept-Ranges': 'bytes', 'X-Cache': 'MISS' };
  if (cl) outH['Content-Length'] = cl;
  if (cr && up.status === 206) outH['Content-Range'] = cr;
  res.writeHead(up.status, outH);
  Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
  return up.status;
}

const IG_RE = /^https?:\/\/(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\/(?:(?:[\w.]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)|stories\/([^/?#]+)\/(\d+)|share\/(?:p|reel)\/([A-Za-z0-9_-]+)|share\/([A-Za-z0-9_-]+))/i;
const IG_IOS_UA = 'Instagram 275.0.0.27.98 (iPhone14,5; iOS 16_3; en_US; en; scale=3.00; 1170x2532; 458229237)';
const IG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const unescHtml = s => String(s || '').replace(/\\u0026/g, '&').replace(/\\\//g, '/').replace(/&amp;/g, '&');
const cleanIgUrl = raw => String(raw || '').trim().replace(/[?&](?:xtok|igsh|rpxt|cplk|mdxt|utm_[^&=]+)=[^&]*/gi, '').replace(/\?+$/, '');
function igShortcodeToId(sc) {
  try {
    let n = 0n;
    for (const ch of String(sc || '')) {
      const idx = IG_ALPHABET.indexOf(ch);
      if (idx < 0) return null;
      n = n * 64n + BigInt(idx);
    }
    return n > 0n ? n.toString() : null;
  } catch { return null; }
}

const igCache = new Map();
async function extractIg(rawUrl, s) {
  const cHit = igCache.get(rawUrl);
  if (cHit && cHit.exp > Date.now()) return cHit.res;
  if (s?.igUpstream) {
    try {
      const r = await fetchWithTimeout(s.igUpstream.replace(/\/+$/, '') + '?url=' + encodeURIComponent(rawUrl), { headers: { 'User-Agent': UA } }, 20000);
      if (r.ok) { const j = await r.json(); if (j && (j.download_url || j.media?.length || j.url)) return { status: 200, body: { success: true, ...j } }; }
    } catch {}
  }
  let targetUrl = cleanIgUrl(rawUrl);
  let m = IG_RE.exec(targetUrl);
  if (!m) return { status: 400, body: { success: false, error: 'Invalid Instagram URL. Pass a public post, reel, or IGTV link.' } };
  if (/\/share\/|instagr\.am/i.test(targetUrl)) {
    try {
      const red = await fetchWithTimeout(targetUrl, { headers: { 'User-Agent': UA }, redirect: 'follow' }, 10000);
      if (red?.url && /instagram\.com/i.test(red.url)) {
        targetUrl = cleanIgUrl(red.url);
        m = IG_RE.exec(targetUrl) || m;
      }
    } catch {}
  }
  const shortcode = m[2] || m[4] || m[5] || m[6];
  if (!m[2]) return { status: 400, body: { success: false, error: 'Public posts, reels, and IGTV links are supported (stories require login).' } };

  const media = [];
  const seen = new Set();
  const pushMedia = (type, url, thumb = null) => {
    const clean = unescHtml(url);
    if (!clean || !clean.startsWith('http') || seen.has(clean)) return;
    seen.add(clean);
    media.push({ type, url: clean, thumbnail: thumb ? unescHtml(thumb) : null });
  };
  let author = null, caption = null, title = null;

  // Strategy 1: Instagram Mobile/iOS public media info API (matching ig_post.py iOS app_id strategy)
  const mediaId = igShortcodeToId(shortcode);
  if (mediaId) {
    for (const host of ['https://i.instagram.com', 'https://www.instagram.com']) {
      try {
        const ir = await fetchWithTimeout(`${host}/api/v1/media/${mediaId}/info/`, {
          headers: { 'User-Agent': IG_IOS_UA, 'X-IG-App-ID': '936619743392459', Accept: 'application/json' }
        }, 10000);
        if (ir.ok) {
          const ij = await ir.json().catch(() => null);
          const item = ij?.items?.[0];
          if (item) {
            author = item.user?.username || author;
            caption = item.caption?.text || caption;
            const pickImg = v => (v?.image_versions2?.candidates || []).sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0))[0]?.url;
            const pickVid = v => (v?.video_versions || []).sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0))[0]?.url;
            if (Array.isArray(item.carousel_media) && item.carousel_media.length) {
              for (const cm of item.carousel_media) {
                const vu = pickVid(cm), iu = pickImg(cm);
                if (vu) pushMedia('video', vu, iu);
                else if (iu) pushMedia('image', iu, iu);
              }
            } else {
              const vu = pickVid(item), iu = pickImg(item);
              if (vu) pushMedia('video', vu, iu);
              else if (iu) pushMedia('image', iu, iu);
            }
            if (media.length) break;
          }
        }
      } catch {}
    }
  }

  // Strategy 2: Instagram embed/captioned endpoint (cookie-less fallback from ig_post.py)
  let embHtml = '';
  if (!media.length) {
    const embedUrl = `https://www.instagram.com/p/${encodeURIComponent(shortcode)}/embed/captioned/`;
    const embRes = await fetchWithTimeout(embedUrl, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', Accept: 'text/html,application/xhtml+xml' }
    }, 15000).catch(() => null);
    embHtml = embRes ? await embRes.text().catch(() => '') : '';

    const gqlMatch = /"gql_data"\s*:\s*(\{.+?\})\s*,\s*"has_next_page"|"shortcode_media"\s*:\s*(\{.+?\})\s*,\s*"extensions"/s.exec(embHtml);
    if (gqlMatch) {
      try {
        const raw = gqlMatch[1] || ('{"shortcode_media":' + gqlMatch[2] + '}');
        const parsed = JSON.parse(raw);
        const sm = parsed.shortcode_media || parsed;
        author = sm.owner?.username || author;
        caption = sm.edge_media_to_caption?.edges?.[0]?.node?.text || caption;
        const sidecar = sm.edge_sidecar_to_children?.edges;
        if (Array.isArray(sidecar) && sidecar.length) {
          for (const e of sidecar) {
            const n = e.node;
            if (n?.video_url) pushMedia('video', n.video_url, n.display_url);
            else if (n?.display_url) pushMedia('image', n.display_url, n.display_url);
          }
        } else if (sm?.video_url) {
          pushMedia('video', sm.video_url, sm.display_url);
        } else if (sm?.display_url) {
          pushMedia('image', sm.display_url, sm.display_url);
        }
      } catch {}
    }
    if (!media.length && embHtml) {
      for (const vm of embHtml.matchAll(/"video_url"\s*:\s*"([^"]+)"/g)) pushMedia('video', vm[1]);
      if (!media.length) {
        const vidTag = /<video[^>]+src="([^"]+)"/i.exec(embHtml);
        if (vidTag) pushMedia('video', vidTag[1]);
      }
      const imgTag = /class="EmbeddedMediaImage"[^>]+src="([^"]+)"/i.exec(embHtml) || /"display_url"\s*:\s*"([^"]+)"/.exec(embHtml);
      if (!media.length && imgTag) pushMedia('image', imgTag[1]);
    }
  }

  // Strategy 3: GraphQL query fallback using CSRF cookie from post page
  if (!media.length) {
    try {
      const pg = await fetchWithTimeout(`https://www.instagram.com/p/${encodeURIComponent(shortcode)}/`, { headers: { 'User-Agent': UA } }, 12000);
      const sc = pg.headers.get('set-cookie') || '';
      const csrf = (/csrftoken=([^;]+)/.exec(sc) || [])[1] || 'missing';
      const body = new URLSearchParams({
        variables: JSON.stringify({ shortcode, fetch_tagged_user_count: null, hoisted_comment_id: null, hoisted_reply_id: null }),
        doc_id: '8845758582119845'
      });
      const gr = await fetchWithTimeout('https://www.instagram.com/graphql/query', {
        method: 'POST',
        headers: { 'User-Agent': UA, 'X-IG-App-ID': '936619743392459', 'X-CSRFToken': csrf, Cookie: `csrftoken=${csrf}`, Referer: `https://www.instagram.com/p/${shortcode}/`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body
      }, 12000);
      const gj = await gr.json().catch(() => null);
      const sm = gj?.data?.xdt_shortcode_media;
      if (sm) {
        author = sm.owner?.username || author;
        caption = sm.edge_media_to_caption?.edges?.[0]?.node?.text || caption;
        const sidecar = sm.edge_sidecar_to_children?.edges;
        if (Array.isArray(sidecar) && sidecar.length) {
          for (const e of sidecar) {
            const n = e.node;
            if (n?.video_url) pushMedia('video', n.video_url, n.display_url);
            else if (n?.display_url) pushMedia('image', n.display_url, n.display_url);
          }
        } else if (sm.video_url) pushMedia('video', sm.video_url, sm.display_url);
        else if (sm.display_url) pushMedia('image', sm.display_url, sm.display_url);
      }
    } catch {}
  }

  // Strategy 4: Optional yt-dlp --extractor-args instagram:app_id=ios (ported from COMMANDS/ig_post.py)
  if (!media.length) {
    try {
      const { execFile } = require('child_process');
      const info = await new Promise(ok => {
        execFile('yt-dlp', ['-J', '--no-warnings', '--skip-download', '--extractor-args', 'instagram:app_id=ios', `https://www.instagram.com/p/${shortcode}/`], { timeout: 22000 }, (e, out) => {
          if (e || !out) return ok(null);
          try { ok(JSON.parse(out)); } catch { ok(null); }
        });
      });
      if (info) {
        const entries = Array.isArray(info.entries) && info.entries.length ? info.entries : [info];
        author = info.uploader_id || info.uploader || info.channel || author;
        title = info.title || title;
        caption = info.description || caption;
        for (const e of entries) {
          if (!e) continue;
          const fmts = (e.formats || []).filter(f => f?.url);
          const both = fmts.filter(f => f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none');
          const thumbs = (e.thumbnails || []).filter(t => t?.url);
          const bestThumb = thumbs.sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)))[0]?.url || e.thumbnail || null;
          if (both.length) {
            const best = both.sort((a, b) => ((b.height || 0) - (a.height || 0)) || ((b.tbr || 0) - (a.tbr || 0)))[0];
            pushMedia('video', best.url, bestThumb);
          } else if (fmts.length) {
            const best = fmts.sort((a, b) => ((b.height || 0) - (a.height || 0)) || ((b.tbr || 0) - (a.tbr || 0)))[0];
            pushMedia('video', best.url, bestThumb);
          } else if (bestThumb) {
            pushMedia('image', bestThumb, bestThumb);
          }
        }
      }
    } catch {}
  }

  // Enrich metadata via Instagram oEmbed (from service_api_info.py)
  if ((!author || !title) && media.length) {
    try {
      const oe = await fetchWithTimeout(`https://www.instagram.com/oembed/?url=${encodeURIComponent(`https://www.instagram.com/p/${shortcode}/`)}`, { headers: { 'User-Agent': UA } }, 5000);
      if (oe.ok) {
        const oj = await oe.json().catch(() => null);
        if (oj) {
          author = author || oj.author_name || null;
          title = title || oj.title || null;
        }
      }
    } catch {}
  }

  if (!media.length) {
    return { status: 404, body: { success: false, error: 'Could not extract Instagram media (post may be private, deleted, or rate-limited).' } };
  }

  author = author || (/class="UsernameText"[^>]*>([^<]+)</i.exec(embHtml) || /"username"\s*:\s*"([^"]+)"/.exec(embHtml) || [])[1] || null;
  caption = caption || (/class="Caption"[^>]*>[\s\S]*?<br\s*\/?>([\s\S]*?)<\/div>/i.exec(embHtml) || [])[1]?.replace(/<[^>]+>/g, '').trim() || null;
  const idxUrl = `/api/ig?url=${encodeURIComponent(rawUrl)}&stream=1`;
  const zipUrl = `/api/ig?url=${encodeURIComponent(rawUrl)}&zip=1`;
  const mappedMedia = media.map((m, i) => ({ ...m, index: i, stream: `${idxUrl}&index=${i}` }));
  const videos = mappedMedia.filter(m => m.type === 'video');
  const pics = mappedMedia.filter(m => m.type === 'image');

  const outRes = {
    status: 200,
    body: {
      success: true,
      count: mappedMedia.length,
      type: mappedMedia.length > 1 ? 'carousel' : mappedMedia[0].type,
      shortcode,
      author,
      title: title || (caption ? caption.slice(0, 80) : null),
      caption,
      thumbnail: mappedMedia[0].thumbnail || (mappedMedia[0].type === 'image' ? mappedMedia[0].url : null),
      download_url: mappedMedia[0].url,
      stream_url: `${idxUrl}&index=0`,
      zip_url: zipUrl,
      videos,
      pics,
      images: pics,
      media: mappedMedia
    }
  };
  igCache.set(rawUrl, { res: outRes, exp: Date.now() + 600000 });
  return outRes;
}

const saavnCache = new Map();
const _normWords = s => String(s || '').toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
const _matchScore = (q, cand) => {
  const a = new Set(_normWords(q)), b = new Set(_normWords(cand));
  if (!a.size || !b.size) return 0;
  let ov = 0; for (const w of a) if (b.has(w)) ov++;
  return ov ? (0.65 * (ov / a.size) + 0.35 * (ov / b.size)) : 0;
};

async function resolveSaavnTrack(query) {
  const clean = String(query || '').trim();
  if (!clean) return null;
  const hit = saavnCache.get(clean);
  if (hit && hit.exp > Date.now()) return hit.track;
  const urls = [
    `https://saavn.sumit.co/api/search/songs?query=${encodeURIComponent(clean)}&limit=5`,
    `https://jiosaavn-api-privatecvc2.vercel.app/search/songs?query=${encodeURIComponent(clean)}&limit=5`
  ];
  for (const u of urls) {
    try {
      const r = await fetchWithTimeout(u, { headers: { 'User-Agent': UA } }, 7000);
      if (!r.ok) continue;
      const j = await r.json().catch(() => null);
      const list = j?.data?.results || [];
      if (!Array.isArray(list) || !list.length) continue;
      const scored = list.map(s => {
        const title = String(s.name || s.title || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        const artist = s.artists?.primary ? s.artists.primary.map(a => a.name).filter(Boolean).join(', ') : String(s.primaryArtists || '');
        const dls = Array.isArray(s.downloadUrl) ? s.downloadUrl : [];
        const bestDl = dls.find(d => /320/.test(d.quality || '')) || dls.find(d => /160/.test(d.quality || '')) || dls[dls.length - 1];
        const audioUrl = bestDl?.url || bestDl?.link || '';
        const imgs = Array.isArray(s.image) ? s.image : [];
        const thumb = (imgs[imgs.length - 1]?.url || imgs[imgs.length - 1]?.link || null);
        return { title, artist, duration: Number(s.duration || 0), thumbnail: thumb, audioUrl, sc: _matchScore(clean, `${artist} ${title}`) };
      }).filter(t => t.audioUrl);
      if (!scored.length) continue;
      scored.sort((a, b) => b.sc - a.sc);
      const best = scored[0];
      if (best.sc >= 0.25 || list.length === 1) {
        saavnCache.set(clean, { track: best, exp: Date.now() + 600000 });
        return best;
      }
      // Single-word or broad match: return top hit if title contains query word
      const qw = _normWords(clean)[0];
      const fallback = scored.find(t => t.title.toLowerCase().includes(qw)) || best;
      saavnCache.set(clean, { track: fallback, exp: Date.now() + 600000 });
      return fallback;
    } catch {}
  }
  return null;
}

async function openSaavnAudio(query, ac) {
  const tr = await resolveSaavnTrack(query);
  if (!tr?.audioUrl) return null;
  try {
    const r = await fetch(tr.audioUrl, { headers: { 'User-Agent': UA }, signal: ac?.signal });
    return r.ok ? r : (cancel(r), null);
  } catch { return null; }
}

const spCache = new Map();
const SP_RE = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|episode)\/([A-Za-z0-9]+)/i;
async function resolveSpotifyMeta(rawInput) {
  const clean = String(rawInput || '').trim();
  const hit = spCache.get(clean);
  if (hit && hit.exp > Date.now()) return hit.meta;
  let targetUrl = clean, spMatch = SP_RE.exec(targetUrl);
  if (/^https?:\/\/(?:spotify\.link|spoti\.fi)\//i.test(targetUrl)) {
    try {
      const red = await fetchWithTimeout(targetUrl, { headers: { 'User-Agent': UA }, redirect: 'follow' }, 8000);
      if (red?.url) { targetUrl = red.url; spMatch = SP_RE.exec(targetUrl) || spMatch; }
    } catch {}
  }
  let meta = { source: spMatch ? 'spotify' : 'search', title: null, artist: null, duration: 0, thumbnail: null, spotifyUrl: spMatch ? targetUrl : null, query: clean };
  if (spMatch) {
    const kind = spMatch[1].toLowerCase(), id = spMatch[2];
    const normUrl = `https://open.spotify.com/${kind}/${id}`;
    meta.spotifyUrl = normUrl;
    const [embRes, oembRes] = await Promise.all([
      fetchWithTimeout(`https://open.spotify.com/embed/${kind}/${id}`, { headers: { 'User-Agent': UA } }, 9000).then(r => r.ok ? r.text() : '').catch(() => ''),
      fetchWithTimeout(`https://open.spotify.com/oembed?url=${encodeURIComponent(normUrl)}`, { headers: { 'User-Agent': UA } }, 7000).then(r => r.ok ? r.json() : null).catch(() => null)
    ]);
    if (embRes) {
      const nm = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(embRes);
      if (nm) {
        try {
          const d = JSON.parse(nm[1]);
          const ent = d?.props?.pageProps?.state?.data?.entity || {};
          meta.title = ent.name || ent.title || meta.title;
          if (Array.isArray(ent.artists) && ent.artists.length) meta.artist = ent.artists.map(a => a?.name).filter(Boolean).join(', ');
          else if (ent.subtitle) meta.artist = ent.subtitle;
          if (ent.duration) meta.duration = Math.round(Number(ent.duration) / 1000);
          const imgs = ent.visualIdentity?.image || ent.coverArt?.sources || [];
          if (imgs.length) meta.thumbnail = imgs[0].url || meta.thumbnail;
        } catch {}
      }
    }
    if (oembRes) {
      meta.title = meta.title || oembRes.title || null;
      meta.artist = meta.artist || oembRes.author_name || null;
      meta.thumbnail = meta.thumbnail || oembRes.thumbnail_url || null;
    }
    meta.query = [meta.artist, meta.title].filter(Boolean).join(' ').trim() || clean;
  } else {
    // Plain song name: keep user's exact query for playback, enrich display metadata via JioSaavn/Deezer/iTunes
    const sv = await resolveSaavnTrack(clean);
    if (sv) {
      meta.title = sv.title; meta.artist = sv.artist || null; meta.duration = sv.duration; meta.thumbnail = sv.thumbnail;
    } else {
      try {
        const dr = await fetchWithTimeout(`https://api.deezer.com/search?q=${encodeURIComponent(clean)}&limit=1`, { headers: { 'User-Agent': UA } }, 5000);
        if (dr.ok) {
          const it = (await dr.json().catch(() => null))?.data?.[0];
          if (it?.title) { meta.title = it.title; meta.artist = it.artist?.name || null; meta.duration = Number(it.duration || 0); meta.thumbnail = it.album?.cover_big || it.album?.cover_medium || null; }
        }
      } catch {}
    }
    meta.query = clean;
  }
  spCache.set(clean, { meta, exp: Date.now() + 600000 });
  return meta;
}

async function handleSpotify(o, s, cacheKey, res, req) {
  const raw = (o.url || o.q || '').trim();
  if (!raw) { res.status(400).json({ success: false, error: 'Missing url or q parameter (pass a Spotify link or song name).' }); return 400; }
  const meta = await resolveSpotifyMeta(raw);
  if (o.info === '1' || o.info === 'true' || o.json === '1') {
    const body = { success: true, ...meta, stream_url: `/api/spotify?${o.url ? 'url' : 'q'}=${encodeURIComponent(raw)}` };
    const buf = Buffer.from(JSON.stringify(body));
    putJson(cacheKey, { buf, type: 'application/json; charset=utf-8', exp: Date.now() + JSON_TTL });
    res.set('X-Cache', 'MISS').status(200).type('application/json').send(buf);
    return 200;
  }
  const base = s.useBackup && s.upstream2 ? s.upstream2 : s.upstream;
  const alt = s.useBackup ? s.upstream : s.upstream2;
  const ack = 'spotify|' + meta.query.toLowerCase();
  const range = req?.get?.('range');
  const hit = cached(ack);
  if (hit) return slice(hit, range, res);
  const ac = new AbortController();
  const cands = [meta.query, meta.title, raw].filter((v, i, a) => v && a.indexOf(v) === i);
  let r = null;
  for (const qTry of cands) {
    r = await openSaavnAudio(qTry, ac);
    if (r) break;
  }
  if (!r) {
    for (const qTry of cands) {
      const aqs = 'q=' + encodeURIComponent(qTry);
      r = await open(base, 'audio', aqs, null, ac).catch(() => null);
      if (r && r.ok) break;
      if (alt && alt !== base) { cancel(r); r = await open(alt, 'audio', aqs, null, ac).catch(() => null); if (r && r.ok) break; }
      cancel(r); r = null;
    }
  }
  if (!r) { res.status(502).json({ success: false, error: 'Spotify audio upstream error, try again.' }); return 502; }
  if (meta.title) res.set('X-Spotify-Title', encodeURIComponent(meta.title));
  res.set('X-Spotify-Query', encodeURIComponent(meta.query));
  return await send(r, req, res, ack, ac);
}

async function handleCustom(ep, o, s, cacheKey, res, req) {
  if (ep === 'terabox') return handleTerabox(o, s, cacheKey, res, req);
  if (ep === 'spotify') return handleSpotify(o, s, cacheKey, res, req);
  const out = await extractIg(o.url, s);
  const list = out.body.media || [];

  if (out.status === 200 && (o.zip === '1' || o.zip === 'true') && list.length) {
    const zipEntries = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      try {
        const fr = await fetchWithTimeout(item.url, { headers: { 'User-Agent': UA, Referer: 'https://www.instagram.com/' } }, 120000);
        if (!fr.ok) continue;
        const data = Buffer.from(await fr.arrayBuffer());
        const ext = item.type === 'video' ? 'mp4' : 'jpg';
        zipEntries.push({ name: `ig_${out.body.shortcode || 'media'}_${i + 1}.${ext}`, data });
      } catch {}
    }
    if (!zipEntries.length) { res.status(502).json({ success: false, error: 'Could not download Instagram files for zip.' }); return 502; }
    const zbuf = buildZip(zipEntries);
    res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="ig_${out.body.shortcode || 'media'}.zip"`, 'Content-Length': zbuf.length });
    res.status(200).send(zbuf);
    return 200;
  }

  const wantJson = o.info === '1' || o.info === 'true' || o.json === '1';
  const wantStream = !wantJson && list.length && (o.stream === '1' || o.stream === 'true' || o.index != null || list.length === 1);
  if (out.status === 200 && wantStream) {
    const idx = Math.min(list.length - 1, Math.max(0, parseInt(o.index || '0', 10) || 0));
    const chosen = list[idx];
    const hdrs = { 'User-Agent': UA, Referer: 'https://www.instagram.com/' };
    const range = req?.get?.('range');
    if (range) hdrs.Range = range;
    const up = await fetchWithTimeout(chosen.url, { headers: hdrs }, 120000);
    const ext = chosen.type === 'video' ? 'mp4' : 'jpg';
    const ct = up.headers.get('content-type') || (chosen.type === 'video' ? 'video/mp4' : 'image/jpeg');
    const outH = { 'Content-Type': ct, 'Content-Disposition': `inline; filename="ig_${out.body.shortcode || 'media'}_${idx + 1}.${ext}"`, 'Accept-Ranges': 'bytes', 'Cross-Origin-Resource-Policy': 'cross-origin', 'X-Cache': 'MISS' };
    const cl = up.headers.get('content-length'), cr = up.headers.get('content-range');
    if (cl) outH['Content-Length'] = cl;
    if (cr && up.status === 206) outH['Content-Range'] = cr;
    res.writeHead(up.status, outH);
    Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
    return up.status;
  }

  const buf = Buffer.from(JSON.stringify(out.body));
  if (out.status === 200) putJson(cacheKey, { buf, type: 'application/json; charset=utf-8', exp: Date.now() + JSON_TTL });
  res.set('X-Cache', 'MISS');
  res.status(out.status).type('application/json').send(buf);
  return out.status;
}

const cacheStats = () => ({ entries: cache.size, bytes: cacheBytes, jsonEntries: jcache.size });
const clearCache = () => { cache.clear(); jcache.clear(); inflight.clear(); cacheBytes = 0; };

module.exports = { EP, open, send, slice, cached, cancel, parseRange, cacheStats, clearCache, inflight, handleCustom, openSaavnAudio };
