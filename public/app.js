// copy that works on http, https and old mobile browsers
function fallbackCopy(text) {
  const t = document.createElement('textarea');
  t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  document.body.appendChild(t); t.focus(); t.select(); t.setSelectionRange(0, text.length);
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) {} t.remove();
  if (!ok) prompt('Copy this:', text);
}
function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  fallbackCopy(text); return Promise.resolve();
}
function toast(msg, type = 'ok') {
  let w = document.getElementById('toasts');
  if (!w) { w = document.createElement('div'); w.id = 'toasts'; w.setAttribute('role', 'status'); document.body.appendChild(w); }
  const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg; w.appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 2600);
}
const flash = (b, txt) => { const o = b.dataset.o || b.textContent; b.dataset.o = o; b.textContent = txt; clearTimeout(b._t); b._t = setTimeout(() => b.textContent = o, 1400); };

document.addEventListener('click', async e => {
  const c = e.target.closest('[data-copy]');
  if (c) { await copyText(c.dataset.copy); flash(c, 'Copied \u2713'); }
  const v = e.target.closest('[data-reveal]');
  if (v) { const code = v.parentElement.querySelector('code'), on = code.textContent === code.dataset.mask; code.textContent = on ? code.dataset.full : code.dataset.mask; v.textContent = on ? 'Hide' : 'Show'; }
  const r = e.target.closest('[data-rename]');
  if (r) {
    const n = prompt('Key name', r.dataset.cur); if (!n || !n.trim()) return;
    const j = await (await fetch('/keys/' + r.dataset.rename + '/rename', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n }) })).json();
    if (j.ok) location.reload(); else toast(j.error || 'Rename failed', 'er');
  }
  const p = e.target.closest('.cpb');
  if (p) { const cl = p.parentElement.cloneNode(true); cl.querySelector('.cpb').remove(); await copyText(cl.textContent.trim()); flash(p, 'Copied \u2713'); }
});

// mobile nav drawer
const menuBtn = document.getElementById('menu-toggle');
const mobDrawer = document.getElementById('mob-drawer');
if (menuBtn && mobDrawer) {
  menuBtn.onclick = () => {
    const open = mobDrawer.classList.toggle('open');
    menuBtn.setAttribute('aria-expanded', String(open));
  };
}

// copy button on every code block marked .cp
document.querySelectorAll('pre.cp').forEach(pre => { const b = document.createElement('button'); b.className = 'cpb'; b.type = 'button'; b.textContent = 'Copy'; pre.appendChild(b); });

// landing page multi-language SDK switcher
const sdkHub = document.getElementById('sdk-hub');
if (sdkHub) {
  const tabs = [...sdkHub.querySelectorAll('[data-sdk]')], blocks = [...sdkHub.querySelectorAll('[data-sdk-code]')];
  tabs.forEach(t => t.addEventListener('click', () => {
    const lang = t.dataset.sdk;
    tabs.forEach(b => b.classList.toggle('is-on', b === t));
    blocks.forEach(p => { p.hidden = p.dataset.sdkCode !== lang; });
  }));
}

// dashboard: create first free key
const mk = document.getElementById('mk');
if (mk) mk.onclick = async () => {
  mk.disabled = true;
  const r = await fetch('/keys/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: document.getElementById('kn').value }) }).then(r => r.json()).catch(() => ({ error: 'Network error, try again.' }));
  if (r.ok) return location.reload(); document.getElementById('msg').textContent = r.error; mk.disabled = false;
};

// dashboard: live API tester
const T = document.getElementById('tester');
if (T) {
  const sel = T.querySelector('select'), inp = T.querySelector('input'), btn = T.querySelector('.row .btn'), out = T.querySelector('.out'), pre = T.querySelector('pre:not(.cp)');
  // each endpoint's main param + input hint
  const PARAM = { artist: 'name', trending: 'n', terabox: 'url', ig: 'url', spotify: 'url' };
  const HINT = { search: 'Song name, e.g. aarzu', audio: 'Song name, e.g. aarzu', video: 'Song name, e.g. aarzu', flac: 'Song name, e.g. ishq', suggest: 'Text, e.g. arijit', artist: 'Artist name, e.g. arijit singh', trending: 'How many songs, e.g. 20 (optional)', terabox: 'Terabox URL, e.g. https://terabox.com/s/1...', ig: 'Instagram Reel/Post URL', spotify: 'Spotify track URL or song name' };
  sel.onchange = () => { inp.placeholder = HINT[sel.value] || ''; };
  const run = async () => {
    const ep = sel.value, q = inp.value.trim(); if (!q && ep !== 'trending') return inp.focus();
    btn.disabled = true; out.innerHTML = '<span class="mu">Loading…</span>'; pre.hidden = true;
    const pKey = ep === 'spotify' && !/^https?:\/\//i.test(q) ? 'q' : (PARAM[ep] || 'q');
    let qs = q ? `${pKey}=${encodeURIComponent(q)}` : ''; if (ep === 'suggest') qs += '&hl=en';
    const url = `/api/${ep}` + (qs ? '?' + qs : '');
    if (ep === 'audio' || ep === 'video' || ep === 'flac' || ep === 'terabox' || ep === 'ig' || ep === 'spotify') {
      const src = url + (qs ? '&' : '?') + 'key=' + encodeURIComponent(T.dataset.key);
      const dl = `<a class="btn g s" href="${src}" download>Download ${ep === 'terabox' || ep === 'ig' ? 'file' : ep}</a>`;
      if (ep === 'ig') {
        out.innerHTML = '<span class="mu">Loading Instagram media…</span>';
        try {
          const r = await fetch(url, { headers: { 'x-api-key': T.dataset.key } });
          const ct = r.headers.get('content-type') || '';
          if (r.ok && /^video\//i.test(ct)) {
            if (r.body?.cancel) r.body.cancel().catch(() => {});
            const m = document.createElement('video');
            m.controls = true; m.autoplay = true; m.preload = 'auto'; m.playsInline = true;
            m.style.cssText = 'width:100%;max-height:380px;border-radius:4px;margin-top:8px';
            m.src = src;
            out.innerHTML = `<span class="pill ok">VIDEO READY</span> ${dl}`;
            out.appendChild(m); btn.disabled = false; return;
          }
          if (r.ok && /^image\//i.test(ct)) {
            if (r.body?.cancel) r.body.cancel().catch(() => {});
            const im = document.createElement('img');
            im.src = src; im.style.cssText = 'max-width:100%;max-height:380px;border-radius:4px;margin-top:8px;display:block';
            out.innerHTML = `<span class="pill ok">PIC READY</span> ${dl}`;
            out.appendChild(im); btn.disabled = false; return;
          }
          const txt = await r.text(); let parsed = null, s = txt;
          try { parsed = JSON.parse(txt); s = JSON.stringify(parsed, null, 2); } catch {}
          if (r.ok && parsed?.media?.length) {
            const zipBtn = `<a class="btn g s" href="${url}&zip=1&key=${encodeURIComponent(T.dataset.key)}" download>Download All (.zip)</a>`;
            out.innerHTML = `<span class="pill ok">${parsed.media.length} ITEMS READY</span> ${zipBtn}`;
            const grid = document.createElement('div');
            grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-top:10px';
            parsed.media.forEach((it, idx) => {
              const box = document.createElement('div');
              box.style.cssText = 'border:1px solid var(--line);padding:8px;border-radius:4px;background:var(--bg2)';
              const mSrc = `${url}&stream=1&index=${idx}&key=${encodeURIComponent(T.dataset.key)}`;
              if (it.type === 'video') {
                const v = document.createElement('video');
                v.controls = true; v.playsInline = true; v.preload = 'metadata';
                v.style.cssText = 'width:100%;max-height:280px;border-radius:4px'; v.src = mSrc;
                box.appendChild(v);
              } else {
                const im = document.createElement('img');
                im.loading = 'lazy'; im.style.cssText = 'width:100%;max-height:280px;object-fit:contain;border-radius:4px'; im.src = mSrc;
                box.appendChild(im);
              }
              const a = document.createElement('a'); a.className = 'btn g s'; a.style.marginTop = '6px';
              a.href = mSrc; a.download = ''; a.textContent = `Download ${it.type === 'video' ? 'Video' : 'Pic'} #${idx + 1}`;
              box.appendChild(a); grid.appendChild(box);
            });
            out.appendChild(grid); btn.disabled = false; return;
          }
          out.innerHTML = `<span class="pill ${r.ok ? 'ok' : 'er'}">HTTP ${r.status}</span>`;
          pre.textContent = s.length > 8000 ? s.slice(0, 8000) + '\n…' : s; pre.hidden = false;
        } catch { out.innerHTML = '<span class="er">Network error, try again.</span>'; }
        btn.disabled = false; return;
      }
      const isVid = ep === 'video' || ep === 'terabox';
      const m = document.createElement(isVid ? 'video' : 'audio');
      m.controls = true; m.autoplay = true; m.preload = 'auto'; if (isVid) m.playsInline = true;
      m.style.cssText = 'width:100%;max-height:380px;margin-top:8px';
      m.src = src;
      const st = document.createElement('div');
      st.className = 'row wrapr';
      st.innerHTML = `<span class="mu">Connecting to ${ep} stream…</span> ${dl}`;
      out.innerHTML = '';
      out.append(st, m);
      m.onloadedmetadata = () => { st.innerHTML = `<span class="pill ok">READY</span> ${dl}`; btn.disabled = false; };
      m.onerror = async () => {
        st.innerHTML = '<span class="er">Checking response…</span>';
        try {
          const r = await fetch(url, { headers: { 'x-api-key': T.dataset.key } });
          const ct = r.headers.get('content-type') || '';
          if (r.ok && /^image\//i.test(ct)) {
            if (r.body?.cancel) r.body.cancel().catch(() => {});
            const im = document.createElement('img'); im.src = src; im.style.cssText = 'max-width:100%;max-height:340px;border-radius:4px;margin-top:8px';
            out.innerHTML = ''; st.innerHTML = `<span class="pill ok">IMAGE READY</span> ${dl}`; out.append(st, im); btn.disabled = false; return;
          }
          if (r.ok && !/json|text/i.test(ct)) {
            if (r.body?.cancel) r.body.cancel().catch(() => {});
            st.innerHTML = `<span class="pill ok">FILE READY</span> ${dl}`; btn.disabled = false; return;
          }
          const txt = await r.text();
          let s; try { s = JSON.stringify(JSON.parse(txt), null, 2); } catch { s = txt; }
          out.innerHTML = `<span class="pill ${r.ok ? 'ok' : 'er'}">HTTP ${r.status}</span> ${r.ok ? dl : ''}`; pre.textContent = s; pre.hidden = false;
        } catch { out.innerHTML = '<span class="er">Network error, try again.</span>'; }
        btn.disabled = false;
      };
      return;
    }
    try {
      const r = await fetch(url, { headers: { 'x-api-key': T.dataset.key } });
      const tag = `<span class="pill ${r.ok ? 'ok' : 'er'}">HTTP ${r.status}</span> `;
      const txt = await r.text(); let parsed = null, s = txt;
      try { parsed = JSON.parse(txt); s = JSON.stringify(parsed, null, 2); } catch {}
      out.innerHTML = tag;
      if (parsed?.download_url) {
        const a = document.createElement('a'); a.className = 'btn s'; a.href = parsed.download_url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Open Download Link';
        out.appendChild(a);
      }
      pre.textContent = s.length > 8000 ? s.slice(0, 8000) + '\n…' : s; pre.hidden = false;
    } catch { out.innerHTML = '<span class="er">Network error, try again.</span>'; }
    btn.disabled = false;
  };
  btn.onclick = run; inp.onkeydown = e => e.key === 'Enter' && run();
}

// scroll reveal + stat count-up animations
const revs = document.querySelectorAll('.reveal');
if (revs.length && 'IntersectionObserver' in window) {
  const io = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (!en.isIntersecting) return;
      en.target.classList.add('is-in');
      en.target.querySelectorAll('[data-count]').forEach(el => {
        if (el.dataset.done) return;
        el.dataset.done = '1';
        const target = parseInt(el.dataset.count, 10) || 0, t0 = performance.now();
        const step = now => {
          const p = Math.min(1, (now - t0) / 700), ease = 1 - Math.pow(1 - p, 3);
          el.textContent = Math.round(target * ease);
          if (p < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      io.unobserve(en.target);
    });
  }, { threshold: 0.12 });
  revs.forEach(r => io.observe(r));
} else {
  revs.forEach(r => r.classList.add('is-in'));
}

// smooth 3D mouse-tilt parallax on hero artwork
const heroStage = document.getElementById('hero-stage');
if (heroStage && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const art = heroStage.querySelector('.t-hero-art');
  if (art) {
    heroStage.addEventListener('mousemove', e => {
      const r = heroStage.getBoundingClientRect();
      const dx = (e.clientX - r.left) / r.width - 0.5;
      const dy = (e.clientY - r.top) / r.height - 0.5;
      art.style.transform = `rotateY(${(dx * 14).toFixed(2)}deg) rotateX(${(-dy * 12).toFixed(2)}deg) scale(1.03)`;
    });
    heroStage.addEventListener('mouseleave', () => { art.style.transform = ''; });
  }
}

// auto-changing hero live wallpaper videos
const vidWrap = document.getElementById('hero-vid-stage');
if (vidWrap) {
  const vids = [...vidWrap.querySelectorAll('.t-hero-vid')];
  const dots = [...document.querySelectorAll('.t-vid-dots [data-vid]')];
  if (vids.length > 1) {
    let idx = 0, tm = null;
    const go = next => {
      const prev = idx;
      idx = ((next % vids.length) + vids.length) % vids.length;
      if (prev === idx) return;
      vids[idx].currentTime = 0;
      vids[idx].play().catch(() => {});
      vids[idx].classList.add('is-on');
      vids[prev].classList.remove('is-on');
      dots.forEach((d, i) => d.classList.toggle('is-on', i === idx));
      setTimeout(() => { if (idx !== prev) vids[prev].pause(); }, 950);
    };
    const arm = () => {
      clearInterval(tm);
      tm = setInterval(() => go(idx + 1), 6000);
    };
    dots.forEach(d => d.addEventListener('click', () => { go(Number(d.dataset.vid) || 0); arm(); }));
    arm();
  }
}
