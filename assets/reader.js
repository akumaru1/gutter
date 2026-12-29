'use strict';
// ---------- panel detection, off the main thread when possible ----------
const DETECT_VERSION = 2;
const Detector = (() => {
  const crew = [], wait = new Map(); let id = 0; // two workers, so two sizes of a page are read at the same time
  const hire = src => {
    const w = new Worker(URL.createObjectURL(new Blob([src + '\nonmessage=e=>{let r;const d=e.data,p=new Uint8ClampedArray(d.b);try{r=d.rects?PanelDetect.balloons(p,d.w,d.h,d.rects,{rtl:d.rtl}):PanelDetect.detect(p,d.w,d.h,{rtl:d.rtl})}catch(x){r={ok:false,panels:[]}}postMessage({id:d.id,r})}'], { type: 'text/javascript' })));
    const c = { w, jobs: 0 }, drop = i => { const f = wait.get(i); if (!f) return null; wait.delete(i); c.jobs--; return f.ok; };
    w.onmessage = e => { const ok = drop(e.data.id); if (ok) ok(e.data.r); }; w.onerror = () => { crew.splice(crew.indexOf(c), 1); for (const [i, f] of wait) if (f.c === c) drop(i)({ ok: false, panels: [] }); }; crew.push(c);
  };
  const ready = fetch('detect.js').then(r => r.text()).then(src => { hire(src); hire(src); }).catch(() => {});
  async function run(img, rtl, long, rects) {
    const k = Math.min(1, long / Math.max(img.width, img.height)), cw = Math.max(1, Math.round(img.width * k)), ch = Math.max(1, Math.round(img.height * k));
    const c = document.createElement('canvas'); c.width = cw; c.height = ch; const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, cw, ch); const d = x.getImageData(0, 0, cw, ch);
    const mate = crew.slice().sort((a, b) => a.jobs - b.jobs)[0];
    if (!mate) return rects ? PanelDetect.balloons(d.data, cw, ch, rects, { rtl }) : PanelDetect.detect(d.data, cw, ch, { rtl });
    return new Promise(ok => { mate.jobs++; wait.set(++id, { ok, c: mate }); mate.w.postMessage({ id, b: d.data.buffer, w: cw, h: ch, rtl, rects }, [d.data.buffer]); });
  }
  return async (img, rtl, rects) => { // with rects: the speech balloons of each of these panels, otherwise the panels
    await ready; if (rects) return run(img, rtl, PanelDetect.TALK_LONG, rects);
    const long = Math.max(img.width, img.height), sizes = [...new Set(PanelDetect.SIZES.map(v => Math.min(v, long)))], rs = []; // a small picture has fewer sizes
    if (sizes.length < 2) return run(img, rtl, long);
    const first = sizes.slice(0, 2).map(v => run(img, rtl, v)); // drawn now, so the picture may be closed while they are read
    rs.push(...await Promise.all(first)); let a = PanelDetect.vote(rs);
    for (const v of sizes.slice(2)) { if (a) break; if (!img.width) return { ok: false, panels: [], closed: true }; rs.push(await run(img, rtl, v)); a = PanelDetect.vote(rs); }
    return a || { ok: false, panels: [] };
  };
})();

const Reader = window.Reader = (() => {
  const cv = $('#cv'), g = cv.getContext('2d', { alpha: false }), box = $('#reader'), FULL = [0, 0, 1, 1];
  let pk = 0, m = null, n = 0, pi = 0, zi = 0, talk = new Map(), imgs = new Map(), store = null, W = 0, H = 0, dpr = 1, cam = { x: 0, y: 0, s: 1 }, base = { x: 0, y: 0, s: 1 }, zoomed = false, dim = 0, shown = null, slide = null, anim = null, raf = 0, token = 0, next = null, edit = null, spinT = 0, hintShown = false;
  const cur = () => imgs.get(n), set = () => D.set, rtl = () => (pk in D.rtl ? D.rtl[pk] : m && m.rtl);
  const key = () => 'panels_' + pk;
  const panelsOf = i => { const e = store.edit[i]; if (e) return e; const a = store.auto[i]; return a && a.length ? a : null; };
  const list = () => (set().panel && panelsOf(n)) || [FULL];
  const rect = () => { if (pi < 0) return FULL; const l = list(); return l[Math.max(0, Math.min(pi, l.length - 1))]; };
  const isFull = r => r[2] - r[0] > 0.985 && r[3] - r[1] > 0.985;

  // ----- zoom in on dialogue. zi = 0 the whole panel, 1..count its balloons (close ones together), count + 1 the whole panel again
  const BARELY = 1.2, sign = i => JSON.stringify([panelsOf(i), !!rtl()]);
  const small = () => { const r = rect(); return isFull(r) || whole(r).s < fit(FULL).s * BARELY; };
  function lines() { // balloons to visit in this panel: only when framing it makes it less than 20% bigger than on the whole page
    if (!set().talk || !set().panel || pi < 0 || edit || !cur() || !panelsOf(n)) return []; // no panels found: this page stays a plain full page
    const t = talk.get(n); if (!t || t.sign !== sign(n)) return [];
    const r = rect(), s = whole(r).s; return !small() ? [] : stops((t.b[Math.min(pi, t.b.length - 1)] || []).filter(b => closeUp(b).s > s * 1.15), s * 1.15);
  }
  function stops(bs, min) { // one view for balloons that can be read together. It never comes back for a balloon that was already fully in view
    const out = [], im = cur(), v = view(), rest = bs.slice();
    while (rest.length) {
      const b = rest.shift(), g = { r: b, cam: closeUp(b) }; let least = g.cam.s;
      for (let i = 0; i < rest.length;) {
        const q = rest[i], c = g.cam, hw = v.w / 2 / c.s, hh = v.h / 2 / c.s, u = [Math.min(g.r[0], q[0]), Math.min(g.r[1], q[1]), Math.max(g.r[2], q[2]), Math.max(g.r[3], q[3])];
        const seen = q[0] * im.width >= c.x - hw && q[2] * im.width <= c.x + hw && q[1] * im.height >= c.y - hh && q[3] * im.height <= c.y + hh, both = closeUp(u), low = Math.min(least, closeUp(q).s);
        if (!seen && (i || both.s < low * 0.8 || both.s <= min)) { i++; continue; } // only the next balloon may widen the view
        g.r = u; least = low; g.cam = seen ? clampCam({ x: (u[0] + u[2]) / 2 * im.width, y: (u[1] + u[3]) / 2 * im.height, s: c.s }, im) : both; rest.splice(i, 1); i = 0;
      }
      out.push(Object.assign(g.cam, { r: g.r }));
    }
    return out;
  }
  const last = () => { const c = lines().length; return c ? c + 1 : 0; };
  const asked = new Map(); let hearing = null; // work in progress, by page
  function listen(i) { // find the balloons of a page once, kept while the comic is open
    if (!set().talk || !set().panel || !panelsOf(i)) return Promise.resolve(); const k = token, g = sign(i), id = k + '/' + i + g, t = talk.get(i); if (t && t.sign === g) return Promise.resolve(); if (asked.has(id)) return asked.get(id);
    const p = (async () => { const b = await Detector(await load(i), !!rtl(), panelsOf(i)); if (k === token && Array.isArray(b)) talk.set(i, { sign: g, b }); })().catch(() => {}).finally(() => asked.delete(id)); asked.set(id, p); return p;
  }

  // ----- camera: x,y = image pixel shown at the middle of the view, s = screen pixels per image pixel
  function view() { const t = set().whole ? 0 : S.insets[0], ed = edit ? 118 + S.insets[1] : 5; return { x: 0, y: t, w: W, h: H - t - ed }; }
  function fit(r, im = cur(), pad = 1) { const v = view(), w = (r[2] - r[0]) * im.width, h = (r[3] - r[1]) * im.height, page = Math.min(v.w / im.width, v.h / im.height); let s = Math.min(v.w / w, v.h / h) * pad; s = Math.min(s, page * 4.5); return { x: (r[0] + r[2]) / 2 * im.width, y: (r[1] + r[3]) / 2 * im.height, s }; }
  const place = c => { const v = view(); return { ox: v.x + v.w / 2 - c.x * c.s, oy: v.y + v.h / 2 - c.y * c.s }; };
  const whole = r => fit(r, cur(), isFull(r) ? 1 : 0.97);
  function closeUp(b) { const c = fit(b, cur(), 0.88); c.s = Math.min(c.s, fit(FULL).s * 2.8); return clampCam(c, cur()); }
  function target() { const b = zi ? lines()[zi - 1] : null; return b ? { x: b.x, y: b.y, s: b.s } : whole(rect()); }
  function clampCam(c, im) { const v = view(); for (const [a, L, V] of [['x', im.width, v.w], ['y', im.height, v.h]]) { const half = V / 2 / c.s; if (L <= half * 2) c[a] = L / 2; else c[a] = Math.max(half, Math.min(L - half, c[a])); } return c; }

  function draw() {
    raf = 0; const now = performance.now(); let more = false;
    if (anim) { const t = Math.min(1, (now - anim.t) / anim.ms), e = 1 - Math.pow(1 - t, 3); for (const k of ['x', 'y']) cam[k] = anim.a[k] + (anim.b[k] - anim.a[k]) * e; cam.s = anim.a.s * Math.pow(anim.b.s / anim.a.s, e); if (anim.r) for (let i = 0; i < 4; i++) shown[i] = anim.r[i] + (anim.r2[i] - anim.r[i]) * e; if (t < 1) more = true; else anim = null; }
    const want = set().panel && !zoomed && !edit && cur() && !isFull(rect()) ? set().dark / 100 : 0; if (Math.abs(want - dim) > 0.01) { dim += (want - dim) * 0.22; more = true; } else dim = want;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = '#050507'; g.fillRect(0, 0, W + 1, H + 1); g.imageSmoothingQuality = 'high'; const im = cur(); let dx = drag, wide = 0;
    if (slide && now - slide.t >= 230) slide = null; // done: only the new page is drawn
    if (slide) { const t = Math.max(0, (now - slide.t) / 230), e = 1 - Math.pow(1 - t, 3); wide = cv.width / dpr; const off = Math.round((slide.from * (1 - e) - slide.dir * wide * e) * dpr) / dpr; paint(slide.im, slide.cam, off, slide.r, slide.dim, wide); dx = off + slide.dir * wide; more = true; }
    if (im) paint(im, cam, dx, shown, dim, wide);
    if (more) tick();
  }
  function paint(im, c, dx, r, d, wide) { // wide: two pages are sliding side by side, so each keeps to its own screen. A zoomed page is bigger than that and would cover the other
    g.save(); if (wide) { g.beginPath(); g.rect(dx, 0, wide, H); g.clip(); }
    const p = place(c); g.drawImage(im, p.ox + dx, p.oy, im.width * c.s, im.height * c.s);
    if (d > 0.005 && r) { g.beginPath(); g.rect(0, 0, W + 1, H + 1); g.rect(p.ox + dx + r[0] * im.width * c.s, p.oy + r[1] * im.height * c.s, (r[2] - r[0]) * im.width * c.s, (r[3] - r[1]) * im.height * c.s); g.fillStyle = `rgba(4,4,7,${d})`; g.fill('evenodd'); }
    g.restore();
  }
  let drag = 0; const tick = () => { if (!raf) raf = requestAnimationFrame(draw); };
  function moveTo(b, ms = 280, r) { anim = { a: { ...cam }, b, t: performance.now(), ms: matchMedia('(prefers-reduced-motion:reduce)').matches ? 1 : ms, r: r && shown ? shown.slice() : null, r2: r }; if (r && !shown) shown = r.slice(); base = b; tick(); }
  function settle(animate) { if (!cur()) return; zoomed = false; const b = target(), r = rect(); if (animate) moveTo(b, 280, r); else { anim = null; cam = { ...b }; base = b; shown = r.slice(); tick(); } }

  // ----- pages
  const url = i => `img/page/${pk}/${i}?v=${m.v || 0}`;
  function load(i) {
    if (i < 0 || i >= m.count) return Promise.reject(new Error('no page')); const have = imgs.get(i); if (have) return Promise.resolve(have); const k = token, w = load.wait || (load.wait = new Map()); if (w.has(pk + '/' + i)) return w.get(pk + '/' + i);
    const id = pk + '/' + i, p = (async () => { const r = await fetch(url(i)); if (!r.ok) throw new Error(r.status === 404 ? 'Codex cannot find this page.' : S.online ? 'Could not load this page.' : 'Cannot reach Codex, and this page is not downloaded.'); const b = await createImageBitmap(await r.blob()); if (k !== token) { b.close(); throw new Error('closed'); } imgs.set(i, b); return b; })().finally(() => w.delete(id));
    w.set(id, p); return p;
  }
  async function scan(i) { // find the panels of a page once, then remember them
    if (store.edit[i] || store.auto[i] !== undefined) return; const im = await load(i), k = token, st = store; const r = await Detector(im, !!rtl()); if (r.closed || k !== token || st.auto[i] !== undefined) return; st.auto[i] = r.ok ? r.panels : []; keepPanels();
  }
  function keepPanels() { D[key()] = store; keep(key()); }
  function ahead() { const k = token, i = n; (async () => { for (const j of [i + 1, i - 1, i + 2]) { if (k !== token || i !== n) return; if (j >= 0 && j < m.count) try { await load(j); if (set().panel && j !== i - 1) await scan(j); if (store.edit[j] || store.auto[j] !== undefined) await listen(j); } catch (e) { return; } } for (const [q, b] of imgs) if (Math.abs(q - n) > 2) { imgs.delete(q); if (!slide || slide.im !== b) b.close(); } })(); }

  async function goPage(i, where = 'first', dir = 0) {
    if (i < 0) return toast('This is the first page'); if (i >= m.count) return end(); const k = ++goPage.id, old = cur(), was = { cam: { ...cam }, r: shown && shown.slice(), dim }, from = drag; drag = 0;
    n = i; pi = zi = 0; hearing = null; chrome(); $('#fail').hidden = true; clearTimeout(spinT); spinT = setTimeout(() => { if (k === goPage.id) $('#spin').hidden = false; }, 180);
    const tk = token; let im;
    try { im = await load(i); if (set().panel) { await scan(i); if (k === goPage.id && tk === token) { const h = hearing = listen(i).finally(() => { if (hearing === h) hearing = null; }); if (where === 'last') await h; } } } catch (e) { if (k !== goPage.id || tk !== token) return; clearTimeout(spinT); $('#spin').hidden = true; tick(); $('#fail').hidden = false; $('#fail p').textContent = e.message; return; }
    if (k !== goPage.id || tk !== token) return; clearTimeout(spinT); $('#spin').hidden = true; const c = list().length;
    pi = where === 'last' ? c - 1 : Math.min(typeof where === 'number' ? where : 0, c - 1); intro = where === 'first' && set().first && set().panel && c > 1;
    zoomed = false; if (intro) { pi = -1; } zi = where === 'last' ? last() : 0;
    const r = pi < 0 ? FULL : rect(); anim = null; base = pi < 0 ? fit(FULL) : target(); cam = { ...base }; shown = r.slice(); dim = !set().panel || isFull(r) ? 0 : set().dark / 100;
    slide = dir && old ? { im: old, cam: was.cam, r: was.r, dim: was.dim, dir: dir * (rtl() ? -1 : 1), t: performance.now(), from } : null; tick(); chrome(); progress(); ahead();
  }
  goPage.id = 0; let intro = false;
  function progress() { setProgress(pk, n, Math.max(0, pi), n === m.count - 1); }
  function step(d) {
    if (edit || !pk) return; if (!cur()) return goPage(n + d, d < 0 ? 'last' : 'first', d); if (d > 0 && !zi && hearing && cur() && pi >= 0 && small()) { const k = goPage.id; hearing.then(() => { if (k === goPage.id) step(d); }); return; } const l = list(), z = last();
    if (z && zi + d >= 0 && zi + d <= z) { zi += d; settle(true); }
    else if (set().panel && pi + d >= 0 && pi + d < l.length) { pi += d; zi = 0; if (d < 0) zi = last(); settle(true); chrome(); progress(); } else goPage(n + d, d < 0 ? 'last' : 'first', d);
  }
  function end() { drag = 0; tick(); if (next) toast('End of this comic', 'Next comic', () => open(next.pk)); else toast('End of this comic'); }

  // ----- bars
  function chrome() {
    if (!m) return; $('#r-title').textContent = m.title; $('#r-page').textContent = `Page ${n + 1} of ${m.count}`; $('#n-cur').textContent = n + 1; $('#n-max').textContent = m.count; const s = $('#slide'); s.max = m.count - 1; s.value = n; s.style.setProperty('--p', (m.count > 1 ? n / (m.count - 1) * 100 : 100) + '%'); $('#bot .row').dir = rtl() ? 'rtl' : 'ltr';
    const c = cur() && store ? list().length : 0, on = set().panel; $('#b-panel').classList.toggle('on', on); const dots = $('#dots'); dots.dir = rtl() ? 'rtl' : 'ltr'; dots.innerHTML = on && c > 1 ? Array.from({ length: c }, (_, i) => `<i class="${i === pi ? 'on' : ''}"></i>`).join('') : '';
    const f = on && c > 1 ? Math.max(0, pi + 1) / c : 1; $('#mini i').style.width = (n + f) / m.count * 100 + '%'; $('#mini').classList.toggle('rtl', !!rtl());
  }
  const bars = v => { box.classList.toggle('clean', !v); chrome(); };
  function toggleBars() { bars(box.classList.contains('clean')); }

  // ----- open and close
  let onScreen = false; // a page of this comic is on screen
  async function open(id, at) {
    closeSheet(); if (pk) await close(true); onScreen = false; m = D.meta[id]; const k = ++token; pk = id; next = null; imgs = new Map(); goPage.id++; box.hidden = false; $('#fail').hidden = true; bars(false); resize(); tick(); native_screen(true);
    if (!m) { try { const c = (await api('/reader/comics/' + id)).books.current; m = D.meta[id] = { pk: id, file: c.filename, title: nice(c.filename), count: c.maxPage + 1, v: c.mtime, cv: c.mtime, rtl: c.readingDirection === 'rtl' }; keep('meta'); } catch (e) { toast(e.message); return close(); } if (k !== token) return; }
    talk.clear(); zi = 0; store = await readJson(key(), null); if (k !== token) return; if (!store || store.count !== m.count) store = { count: m.count, v: DETECT_VERSION, auto: {}, edit: {} }; if (store.v !== DETECT_VERSION) { store.v = DETECT_VERSION; store.auto = {}; }
    let ask = null; if (at === undefined && S.online) { ask = syncInfo(id, k); await Promise.race([ask, new Promise(r => setTimeout(r, 1200))]); if (k !== token) return; } else if (S.online) syncInfo(id, k);
    const p = D.prog[id]; let start = at !== undefined ? at : p && !(p.fin && p.page >= m.count - 1) ? p.page || 0 : 0; start = Math.min(start, m.count - 1); onScreen = true;
    goPage(start, p && p.page === start && at === undefined ? p.pi || 0 : 'first'); if (!D.set.hint) { D.set.hint = true; keep('set'); setTimeout(() => toast('Tap the sides to move, the middle for the menu, double tap to zoom', '', null, 4500), 700); }
  }
  async function syncInfo(id, k) { try { const { ahead } = await syncOne(id); const b = (await api('/reader/comics/' + id)).books; if (k !== token) return; next = b.next || null; if (ahead) further(ahead); } catch (e) { if (e.auth && k === token) toast('Signed out of Codex. Progress is kept on this phone.'); } }
  function further(p) { // nothing is sent to Codex until one of these is chosen, or the reader passes that page
    if (edit) { const k = token; return void setTimeout(() => { if (k === token) further(p); }, 1000); }
    const id = pk, q = D.prog[id], pick = fn => () => { if (pk !== id) return; delete q.hold; fn(); };
    sheet('Another device is on page ' + (p + 1), [act('Go to page ' + (p + 1), pick(() => { q.page = p; q.pi = 0; if (q.due === undefined) q.dirty = false; keep('prog'); goPage(p); }), 'on'), act('Stay on page ' + (n + 1), pick(() => { q.page = n; q.dirty = true; q.ts = Date.now(); q.seq = (q.seq || 0) + 1; keep('prog'); pushSoon(id); }))], 'Staying here replaces that page in Codex.');
  }
  async function close(stay) { const id = pk, q = D.prog[id], left = id && q && (q.dirty || q.hold !== undefined); if (edit) stopEdit(); token++; pk = 0; flushAll(); for (const b of imgs.values()) b.close(); imgs = new Map(); m = null; slide = anim = null; shown = null; if (stay) { if (left) syncOne(id).catch(() => {}); return; } box.hidden = true; $('#pages').hidden = true; $('#toast').hidden = true; native_screen(false); render(); if (left) syncOne(id).then(() => { if ($('#reader').hidden) render(); }).catch(tellBlocked); }
  function native_screen(on) { Native.screen(on, on && set().awake, on && set().volume); }
  function resize() { const w = innerWidth, h = innerHeight, d = Math.min(3, devicePixelRatio || 1); if (w !== W || h !== H || d !== dpr) { W = w; H = h; dpr = d; if (pk && cur() && zi > last()) zi = 0; cv.width = Math.round(w * d); cv.height = Math.round(h * d); } if (!pk || !cur()) return tick(); if (edit) return layoutEdit(); if (!zoomed && pi >= 0) settle(false); else { clampCam(cam, cur()); tick(); } }
  addEventListener('resize', resize);

  // ----- touch: tap, double tap, swipe, pinch, pan
  const pts = new Map(); let g0 = null, lastTap = null, tapT = 0, vel = [0, 0];
  const mid = () => { const a = [...pts.values()]; return a.length > 1 ? [(a[0].x + a[1].x) / 2, (a[0].y + a[1].y) / 2, Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y)] : [a[0].x, a[0].y, 0]; };
  function grab() { const [x, y, d] = mid(); g0 = { x, y, d, cam: { ...cam }, moved: g0 ? g0.moved : false, multi: pts.size > 1 || (g0 && g0.multi), t: performance.now() }; }
  cv.addEventListener('pointerdown', e => { if (!cur() || edit) return; try { cv.setPointerCapture(e.pointerId); } catch (x) { /* pointer already gone */ } if (!pts.size) { g0 = null; vel = [0, 0]; } pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pts.size > 1 || zoomed) { if (anim) { anim = null; } } grab(); });
  cv.addEventListener('pointermove', e => {
    const p = pts.get(e.pointerId); if (!p || !g0) return; vel = [vel[0] * 0.6 + (e.clientX - p.x) * 0.4, vel[1] * 0.6 + (e.clientY - p.y) * 0.4]; p.x = e.clientX; p.y = e.clientY; const [x, y, d] = mid(); if (Math.hypot(x - g0.x, y - g0.y) > 9 || Math.abs(d - g0.d) > 9) g0.moved = true; if (!g0.moved) return; const im = cur(); if (!im) return;
    if (pts.size > 1) { const page = fit(FULL).s, s = Math.max(page * 0.85, Math.min(page * 9, g0.cam.s * d / (g0.d || d))), v = view(), cx = v.x + v.w / 2, cy = v.y + v.h / 2, ix = g0.cam.x + (g0.x - cx) / g0.cam.s, iy = g0.cam.y + (g0.y - cy) / g0.cam.s; zoomed = true; anim = null; cam = { s, x: ix - (x - cx) / s, y: iy - (y - cy) / s }; drag = 0; }
    else if (zoomed) { cam.x = g0.cam.x - (x - g0.x) / cam.s; cam.y = g0.cam.y - (y - g0.y) / cam.s; clampCam(cam, im); }
    else if (!g0.multi) drag = (x - g0.x) * 0.45; tick();
  });
  const lift = e => {
    if (!pts.has(e.pointerId)) return; const q = pts.get(e.pointerId), was = g0; pts.delete(e.pointerId); if (pts.size) return grab(); if (!was) return;
    if (e.type === 'pointercancel') { drag = 0; tick(); return; }
    if (was.multi) { const page = fit(FULL).s; if (cam.s <= page * 1.02 && isFull(rect()) && !zi) settle(true); else if (Math.abs(cam.s / base.s - 1) < 0.05 && cam.s > page * 1.02) settle(true); else { const b = clampCam({ ...cam, s: Math.max(page, cam.s) }, cur()); anim = { a: { ...cam }, b, t: performance.now(), ms: 160 }; tick(); } return; }
    if (was.moved) { if (zoomed) { const b = clampCam({ s: cam.s, x: cam.x - vel[0] * 9 / cam.s, y: cam.y - vel[1] * 9 / cam.s }, cur()); if (Math.hypot(...vel) > 2) { anim = { a: { ...cam }, b, t: performance.now(), ms: 420 }; tick(); } return; }
      const dx = q.x - was.x, dy = q.y - was.y; if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.2) { const d = (dx < 0 ? 1 : -1) * (rtl() ? -1 : 1); const z = last(), inPage = (z && zi + d >= 0 && zi + d <= z) || (set().panel && pi + d >= 0 && pi + d < list().length); if (inPage) drag = 0; step(d); if (drag && !slide) { drag = 0; tick(); } } else { drag = 0; tick(); } return; }
    if (performance.now() - was.t > 450) return; const now = performance.now();
    if (lastTap && now - lastTap.t < 300 && Math.hypot(q.x - lastTap.x, q.y - lastTap.y) < 46) { clearTimeout(tapT); lastTap = null; return dbl(q.x, q.y); }
    lastTap = { t: now, x: q.x, y: q.y }; clearTimeout(tapT); tapT = setTimeout(() => { lastTap = null; tap(q.x); }, 260);
  };
  cv.addEventListener('pointerup', lift); cv.addEventListener('pointercancel', lift);
  function tap(x) { if (!pk || edit) return; const f = x / W, open = !box.classList.contains('clean'); if (open) return bars(false); if (f < 0.27) step(rtl() ? 1 : -1); else if (f > 0.73) step(rtl() ? -1 : 1); else bars(true); }
  function dbl(x, y) { if (!cur()) return; if (zoomed) return settle(true); const v = view(), cx = v.x + v.w / 2, cy = v.y + v.h / 2, page = fit(FULL).s, s = Math.min(page * 9, Math.max(cam.s * 2.2, page * 2)); const ix = cam.x + (x - cx) / cam.s, iy = cam.y + (y - cy) / cam.s; zoomed = true; anim = { a: { ...cam }, b: clampCam({ s, x: ix - (x - cx) / s, y: iy - (y - cy) / s }, cur()), t: performance.now(), ms: 240 }; tick(); }

  // ----- buttons
  $('#b-back').onclick = () => close(); $('#fail button').onclick = () => goPage(n);
  $('#b-panel').onclick = () => { setPanel(!set().panel); toast(set().panel ? 'Reading panel by panel' : 'Reading full pages'); };
  async function setPanel(v) { set().panel = v; keep('set'); pi = zi = 0; chrome(); if (!cur()) return; const k = goPage.id; if (v && !panelsOf(n)) await scan(n).catch(() => {}); if (v) await listen(n); if (k !== goPage.id) return; settle(true); chrome(); ahead(); if (v && !panelsOf(n)) toast('Not sure about the panels here, so this stays a full page'); }
  const sl = $('#slide'); let bub = 0; sl.oninput = () => { const v = +sl.value; $('#n-cur').textContent = v + 1; sl.style.setProperty('--p', (m.count > 1 ? v / (m.count - 1) * 100 : 100) + '%'); $('#bubble').hidden = false; $('#bubble b').textContent = 'Page ' + (v + 1); clearTimeout(bub); bub = setTimeout(() => { if (m) $('#bubble img').src = `img/thumb/${pk}/${v}?v=${m.v || 0}`; }, 90); };
  sl.onchange = () => { clearTimeout(bub); $('#bubble').hidden = true; $('#bubble img').removeAttribute('src'); if (+sl.value !== n) goPage(+sl.value); };

  // pages viewer: small pictures, loaded a few at a time, the visible ones first
  const pq = []; let running = 0; const pump = () => { while (running < 4 && pq.length) { const im = pq.pop(); if (!im.isConnected || !im.dataset.src || im.dataset.vis !== '1') continue; running++; im.onload = im.onerror = e => { running--; if (e.type === 'load') im.className = 'in'; else im.removeAttribute('src'); pump(); }; im.src = im.dataset.src; delete im.dataset.src; } };
  const io = new IntersectionObserver(es => { for (const e of es) { e.target.dataset.vis = e.isIntersecting ? '1' : '0'; if (e.isIntersecting && e.target.dataset.src) pq.push(e.target); } pump(); }, { root: $('#pages'), rootMargin: '250px' });
  $('#pages header button').onclick = () => { $('#pages').hidden = true; };
  $('#b-pages').onclick = () => { const P = $('#pages'), G = P.querySelector('.grid'); io.disconnect(); pq.length = 0; running = 0; G.innerHTML = ''; G.dir = rtl() ? 'rtl' : 'ltr'; const f = document.createDocumentFragment();
    for (let i = 0; i < m.count; i++) { const c = el(`<button class="card ${i === n ? 'on' : ''}"><div class="cov"><img alt="" data-src="img/thumb/${pk}/${i}?v=${m.v || 0}"></div><small>${i + 1}${store.edit[i] ? ', edited' : ''}</small></button>`); c.onclick = () => { P.hidden = true; bars(false); if (i !== n) goPage(i); }; f.append(c); }
    G.append(f); P.hidden = false; const o = G.querySelector('.on'); if (o) o.scrollIntoView({ block: 'center' }); G.querySelectorAll('img').forEach(i => io.observe(i)); };

  $('#b-opts').onclick = () => {
    const sw = (label, sub, get, put, help) => { const b = el(`<button class="opt" role="switch" aria-checked="${!!get()}"><span>${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</span><i class="sw"></i></button>`); b.onclick = () => { put(!get()); b.setAttribute('aria-checked', !!get()); keep('set'); }; if (!help) return b; const d = el('<div class="helped"></div>'), q = el(`<button class="q" aria-label="About ${esc(label)}">?</button>`); q.onclick = () => explain(label, help); d.append(b, q); return d; };
    const o = D.set, dk = el(`<label class="opt"><span style="flex:0 0 40%">Darkness<small>Around the panel, ${o.dark}%</small></span><input type="range" min="0" max="100" value="${o.dark}" style="--p:${o.dark}%" aria-label="Darkness"></label>`), r = dk.querySelector('input'); r.oninput = () => { o.dark = +r.value; r.style.setProperty('--p', r.value + '%'); dk.querySelector('small').textContent = 'Around the panel, ' + r.value + '%'; keep('set'); tick(); };
    sheet('Options', [sw('Read panel by panel', '', () => o.panel, v => setPanel(v)), sw('Zoom in on dialogue', '', () => o.talk, v => { o.talk = v; zi = 0; settle(true); if (v) { listen(n); ahead(); } }, [
      'A panel that barely grows when it is framed (less than 20% bigger than on the whole page, like one that already spans the page width) comes out small and its text is hard to read. With this option Gutter reads it in steps: first the whole panel, then the speech balloons zoomed in, in reading order, and the whole panel again before moving on. Balloons that can be read together share one stop.',
      'It only does this with panels that fit the screen badly and have balloons. The rest are shown as usual, and so is a page where no panels were found. Balloons are found on this phone, so an unusual one can be missed.']), dk, sw('Show the whole page first', 'Before its first panel', () => o.first, v => { o.first = v; }), sw('Manga direction', 'Right to left, this comic only', rtl, v => { D.rtl[pk] = v; keep('rtl'); store.auto = {}; keepPanels(); goPage(n); }), sw('Use the whole screen', 'Also behind the camera', () => o.whole, v => { o.whole = v; resize(); }), sw('Volume buttons turn panels', '', () => o.volume, v => { o.volume = v; native_screen(true); }), sw('Keep the screen on', '', () => o.awake, v => { o.awake = v; native_screen(true); })]); $('#shade').style.background = 'none';
  };
  new MutationObserver(() => { if ($('#shade').hidden) $('#shade').style.background = ''; }).observe($('#shade'), { attributes: true, attributeFilter: ['hidden'] });

  // ----- panel editor
  function saveEdit(l, at) { store.edit[n] = l.map(r => r.map(v => Math.round(v * 1e4) / 1e4)); keepPanels(); set().panel = true; pi = Math.max(0, Math.min(at, l.length - 1)); zi = 0; listen(n); settle(true); chrome(); progress(); }
  $('#b-edit').onclick = () => {
    if (!cur()) return; if (!set().panel) { set().panel = true; keep('set'); } const go = () => {
      if (pi < 0) pi = 0; zi = 0; settle(true); chrome(); const l = list().map(r => r.slice()), i = pi, has = !!panelsOf(n), c = l.length, uni = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
      const row = (...b) => { const d = el('<div class="two"></div>'); d.append(...b); return d; };
      sheet('Edit panels', [act('Resize this panel…', () => startEdit('box', l[i].slice(), r => { l[i] = r; saveEdit(l, i); }, 'Drag the corners or the sides. Drag inside to move it.')),
        row(act('Merge with previous', () => { l.splice(i - 1, 2, uni(l[i - 1], l[i])); saveEdit(l, i - 1); }, '', i < 1), act('Merge with next', () => { l.splice(i, 2, uni(l[i], l[i + 1])); saveEdit(l, i); }, '', i >= c - 1)),
        row(act('Split top / bottom…', () => startEdit('h', l[i], v => { const r = l[i]; l.splice(i, 1, [r[0], r[1], r[2], v], [r[0], v, r[2], r[3]]); saveEdit(l, i); }, 'Drag the line to where the panel splits.')), act('Split left / right…', () => startEdit('v', l[i], v => { const r = l[i], p = [[r[0], r[1], v, r[3]], [v, r[1], r[2], r[3]]]; if (rtl()) p.reverse(); l.splice(i, 1, ...p); saveEdit(l, i); }, 'Drag the line to where the panel splits.'))),
        row(act('Read it earlier', () => { [l[i - 1], l[i]] = [l[i], l[i - 1]]; saveEdit(l, i - 1); }, '', i < 1), act('Read it later', () => { [l[i + 1], l[i]] = [l[i], l[i + 1]]; saveEdit(l, i + 1); }, '', i >= c - 1)),
        act('Add a panel…', () => startEdit('box', [0.25, 0.35, 0.75, 0.65], r => { if (has) l.splice(i + 1, 0, r); else l.splice(0, 1, r); saveEdit(l, has ? i + 1 : 0); }, 'Place the new panel, then save.', true)),
        act('Remove this panel', () => { l.splice(i, 1); saveEdit(l, i); }, '', c < 2), act('Restore the detected panels', async () => { delete store.edit[n]; delete store.auto[n]; keepPanels(); pi = zi = 0; await scan(n).catch(() => {}); listen(n); settle(true); chrome(); toast(panelsOf(n) ? 'Detected panels restored' : 'Not sure about this page, so it stays a full page'); }, 'red', !store.edit[n])], has ? `Panel ${i + 1} of ${c}` : 'No panels found on this page. Split it or add one.'); };
    if (panelsOf(n)) go(); else scan(n).catch(() => {}).then(go);
  };
  const eb = $('#ed-box'), line = $('#ed-line'); eb.innerHTML = [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1], [0, 2], [1, 2], [2, 2]].map(([a, b]) => `<i data-a="${a}" data-b="${b}" style="left:${a * 50}%;top:${b * 50}%"></i>`).join('');
  function startEdit(kind, r, done, hint, page) { edit = { kind, r: kind === 'box' ? r : r.slice(), done, v: kind === 'h' ? (r[1] + r[3]) / 2 : (r[0] + r[2]) / 2, page }; bars(false); $('#mini').hidden = true; $('#ed').hidden = false; $('#ed-bar p').textContent = hint; eb.hidden = false; line.hidden = kind === 'box'; line.className = kind; eb.querySelectorAll('i').forEach(i => { i.hidden = kind !== 'box'; }); frameEdit(false); }
  function frameEdit(animate) { const r = edit.r, px = (r[2] - r[0]) * 0.18 + 0.04, py = (r[3] - r[1]) * 0.18 + 0.03, f = edit.page ? FULL : [Math.max(-0.02, r[0] - px), Math.max(-0.02, r[1] - py), Math.min(1.02, r[2] + px), Math.min(1.02, r[3] + py)], b = fit(f, cur(), 0.94); anim = null; cam = b; zoomed = false; draw(); layoutEdit(); }
  function layoutEdit() { if (!edit) return; const im = cur(), p = place(cam), X = v => p.ox + v * im.width * cam.s, Y = v => p.oy + v * im.height * cam.s, r = edit.r; Object.assign(eb.style, { left: X(r[0]) + 'px', top: Y(r[1]) + 'px', width: X(r[2]) - X(r[0]) + 'px', height: Y(r[3]) - Y(r[1]) + 'px' }); if (edit.kind === 'h') Object.assign(line.style, { left: X(r[0]) + 'px', width: X(r[2]) - X(r[0]) + 'px', top: Y(edit.v) + 'px', height: '' }); if (edit.kind === 'v') Object.assign(line.style, { top: Y(r[1]) + 'px', height: Y(r[3]) - Y(r[1]) + 'px', left: X(edit.v) + 'px', width: '' }); tick(); }
  function stopEdit() { edit = null; $('#ed').hidden = true; $('#mini').hidden = false; }
  $('#ed-no').onclick = () => { stopEdit(); settle(true); }; $('#ed-yes').onclick = () => { const e = edit; stopEdit(); e.done(e.kind === 'box' ? e.r : e.v); };
  let ep = null; $('#ed').addEventListener('pointerdown', e => { if (!edit || ep || e.target.closest('#ed-bar')) return; const h = e.target.closest('#ed-box i'); if (edit.kind === 'box' && !h && e.target !== eb) return; ep = { id: e.pointerId, x: e.clientX, y: e.clientY, r: edit.r.slice(), v: edit.v, a: h ? +h.dataset.a : -1, b: h ? +h.dataset.b : -1 }; $('#ed').setPointerCapture(e.pointerId); });
  $('#ed').addEventListener('pointermove', e => {
    if (!ep || e.pointerId !== ep.id || !edit) return; const im = cur(), dx = (e.clientX - ep.x) / (im.width * cam.s), dy = (e.clientY - ep.y) / (im.height * cam.s), r = edit.r, o = ep.r, lim = (v, a, b) => Math.max(a, Math.min(b, v)), M = 0.03;
    if (edit.kind === 'h') edit.v = lim(ep.v + dy, r[1] + M, r[3] - M); else if (edit.kind === 'v') edit.v = lim(ep.v + dx, r[0] + M, r[2] - M);
    else if (ep.a < 0) { const x = lim(dx, -o[0], 1 - o[2]), y = lim(dy, -o[1], 1 - o[3]); edit.r = [o[0] + x, o[1] + y, o[2] + x, o[3] + y]; }
    else { if (ep.a === 0) r[0] = lim(o[0] + dx, 0, r[2] - M); if (ep.a === 2) r[2] = lim(o[2] + dx, r[0] + M, 1); if (ep.b === 0) r[1] = lim(o[1] + dy, 0, r[3] - M); if (ep.b === 2) r[3] = lim(o[3] + dy, r[1] + M, 1); } layoutEdit();
  });
  for (const k of ['pointerup', 'pointercancel']) $('#ed').addEventListener(k, e => { if (ep && e.pointerId === ep.id) { ep = null; if (edit && edit.kind === 'box' && !edit.page) frameEdit(); } });

  Bus.key = k => { if (!$('#sheet').hidden || !$('#pages').hidden) return; step(k === 'next' ? 1 : -1); };
  return { open, close, resize, further, get shown() { return onScreen; }, back() { if (edit) { stopEdit(); settle(true); } else close(); }, resumed() { native_screen(true); if (S.online && pk) syncInfo(pk, token); }, get pk() { return pk; }, get state() { return { n, pi, zi, talk: cur() ? lines() : [], zoomed, dim, cam: { ...cam }, base: { ...base }, panels: store && panelsOf(n), edited: !!(store && store.edit[n]), edit: edit && { ...edit } }; } };
})();
