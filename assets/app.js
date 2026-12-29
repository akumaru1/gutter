'use strict';
const $ = s => document.querySelector(s), el = (h) => { const t = document.createElement('template'); t.innerHTML = h.trim(); return t.content.firstElementChild; };
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const icon = n => `<svg><use href="#i-${n}"/></svg>`;

// ---------- native bridge ----------
const waits = new Map(); let callId = 0;
function native(op, a = '', b = '', c = '') { return new Promise((ok, no) => { const id = ++callId; waits.set(id, [ok, no]); Native.call(id, op, String(a), String(b), String(c)); }); }
window.onReply = (id, ok, text) => { const w = waits.get(id); waits.delete(id); if (w) ok ? w[0](text) : w[1](Object.assign(new Error(text), { net: true })); };
const Bus = {}; window.onNative = (n, d) => { const f = Bus[n]; if (f) f(d); };
Bus.insets = s => { const [t, b] = String(s).split(',').map(Number); const r = document.documentElement.style; r.setProperty('--it', (t || 0) + 'px'); r.setProperty('--ib', (b || 0) + 'px'); S.insets = [t || 0, b || 0]; if (window.Reader) Reader.resize(); };

// ---------- saved data ----------
const S = { insets: [24, 0], tab: 'browse', path: [], online: true, signed: true };
const D = { set: { panel: true, talk: true, sort: 'codex', dark: 78, whole: false, first: false, volume: true, awake: true }, prog: {}, meta: {}, rtl: {} };
const timers = {};
function keep(name) { clearTimeout(timers[name]); timers[name] = setTimeout(() => flush(name), 350); }
function flush(name) { clearTimeout(timers[name]); delete timers[name]; return native('write', name, JSON.stringify(D[name])).catch(() => toast('Could not save to this phone. Is storage full?')); }
function flushAll() { for (const n of Object.keys(timers)) flush(n); }
async function readJson(name, def) { try { const t = await native('read', name); return t ? JSON.parse(t) : def; } catch (e) { return def; } }

// ---------- Codex ----------
async function api(path, method = 'GET', body) {
  let t; try { t = await native('http', method, path, body ? JSON.stringify(body) : ''); } catch (e) { setOnline(false); throw e; }
  setOnline(true); const i = t.indexOf('\n'), st = +t.slice(0, i); let j = null; try { j = JSON.parse(t.slice(i + 1)); } catch (e) { /* not json */ }
  if (st === 401 || st === 403) { S.signed = false; authAt = 0; if ($('#reader').hidden) banner(); throw Object.assign(new Error('Please sign in again.'), { auth: true }); }
  if (st >= 400 || !j) throw Object.assign(new Error(st === 404 ? 'Codex does not have this any more.' : 'Codex answered with an error (' + st + ').'), { status: st });
  return j.data;
}
function setOnline(v) { if (S.online !== v) { S.online = v; if (v) setTimeout(syncAll, 50); if ($('#reader').hidden) banner(); } }
let authAt = 0;
async function checkUser() { // Codex accepts progress from guests too, so make sure it is really this user
  if (S.signed && Date.now() - authAt < 60000) return; const p = await api('/auth/profile'), was = S.signed; S.signed = true; S.user = p.username; if (!was && $('#reader').hidden) banner(); authAt = Date.now();
}

// ---------- progress ----------
// prog[pk] = {page, pi, fin, dirty, base, ts, due, hold}. base = the page Codex had when we last agreed with it.
// due = read or unread, not saved in Codex yet. hold = a further page from another device: nothing is sent until the reader chooses.
function setProgress(pk, page, pi, last) {
  const p = D.prog[pk] || (D.prog[pk] = { base: 0 }), moved = p.page !== page;
  p.pi = pi; if (moved || (last && !p.fin)) { p.page = page; p.dirty = true; if (last) p.fin = p.due = true; p.ts = Date.now(); p.seq = (p.seq || 0) + 1; pushSoon(pk); }
  keep('prog');
}
let pushT; function pushSoon(pk) { clearTimeout(pushT); pushT = setTimeout(() => syncOne(pk).then(r => { if (r.ahead && window.Reader && Reader.pk === pk) Reader.further(r.ahead); }).catch(tellBlocked), 900); }
const busy = {};
async function syncOne(pk) { // returns the server page if another device is further
  if (busy[pk]) return busy[pk]; const run = async () => {
    await checkUser(); const cur = (await api('/reader/comics/' + pk)).books.current, m = D.meta[pk];
    if (m && cur.filename !== m.file) { D.prog[pk] && (D.prog[pk].dirty = false); keep('prog'); throw new Error('This comic changed in Codex.'); }
    const rs = cur.readState || { page: 0, finished: false }, sp = rs.page || 0, p = D.prog[pk]; let ahead = null;
    if (!p) { D.prog[pk] = { page: sp, pi: 0, fin: !!rs.finished, dirty: false, base: sp, ts: sp ? 1 : 0 }; keep('prog'); return { ahead, cur }; }
    if (sp > p.page && (sp !== (p.base || 0) || p.hold !== undefined)) { // another device is further
      if (window.Reader && Reader.pk === pk && Reader.shown) { if (p.hold !== sp) ahead = sp; p.hold = p.base = sp; keep('prog'); return { ahead, cur }; }
      if (p.dirty) { p.page = p.base = sp; p.pi = 0; p.fin = p.fin || !!rs.finished; p.dirty = p.due === true && !rs.finished; delete p.hold; delete p.unread; if (!p.dirty) delete p.due; keep('prog'); if (!p.dirty) return { ahead, cur }; }
    }
    delete p.hold;
    if (!p.dirty) { if (sp !== p.page) { p.page = sp; p.pi = 0; } p.fin = !!rs.finished; p.base = sp; keep('prog'); return { ahead, cur }; }
    await push(pk, cur.maxPage); return { ahead, cur };
  };
  busy[pk] = run().finally(() => { delete busy[pk]; }); return busy[pk];
}
// Codex answers 200 but saves nothing for a comic outside the filter or search left on in its web page. So read it back, and send the page by a way that ignores filters.
async function push(pk, max) {
  const p = D.prog[pk], seq = p.seq, page = p.page, fin = p.due !== undefined ? p.due : p.fin && page >= max ? true : p.unread ? false : undefined;
  const send = async () => { await api('/comics/' + pk + '/read-state', 'PATCH', fin === undefined ? { page } : { page, finished: fin }); return check(); };
  const check = async () => { const c = (await api('/reader/comics/' + pk)).books.current, r = c.readState || {}; max = c.maxPage; return { page: (r.page || 0) === page, all: (r.page || 0) === page && (fin === undefined || !!r.finished === fin) }; };
  let r = await send();
  if (!r.page) { await native('http', 'PUT', '/opds/v2.0/comics/' + pk + '/position', JSON.stringify({ progression: max ? page / max : 0 })); r = fin === undefined ? await check() : await send(); }
  if (r.page) p.base = page; keep('prog');
  if (!r.all) throw Object.assign(new Error('Codex did not save this because a filter or search is on there. Clear it in Codex, then sync again.'), { blocked: true });
  if (p.seq === seq) { p.dirty = false; delete p.unread; delete p.due; } else pushSoon(pk);
  S.syncedAt = Date.now(); keep('prog');
}
let told = false; function tellBlocked(e) { if (e.blocked && !told) { told = true; toast(e.message, '', null, 6000); } }
let syncing = false;
async function syncAll(show) {
  if (syncing) return; syncing = true; let n = 0, err = '';
  try { for (const pk of Object.keys(D.prog)) if (D.prog[pk].dirty && !(window.Reader && Reader.pk === +pk)) { try { await syncOne(+pk); n++; } catch (e) { err = e.message; if (e.net || e.auth) break; } } } finally { syncing = false; }
  if (show) toast(err || (n ? n + (n > 1 ? ' comics' : ' comic') + ' synced' : 'Everything is already synced')); if ((n || err) && $('#reader').hidden) { S.tab === 'account' ? render() : banner(); }
}
const waiting = () => Object.values(D.prog).filter(p => p.dirty).length;

// ---------- small UI helpers ----------
let toastT; function toast(text, act, fn, ms) { const t = $('#toast'); t.innerHTML = '<span>' + esc(text) + '</span>'; if (act) { const b = el('<button>' + esc(act) + '</button>'); b.onclick = () => { t.hidden = true; fn(); }; t.append(b); } t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms || (act ? 7000 : 2600)); }
function sheet(title, nodes, sub) {
  const s = $('#sheet'); s.innerHTML = `<header><h2>${esc(title)}</h2><button class="rb" aria-label="Close">${icon('x')}</button></header>` + (sub ? `<p class="sub">${esc(sub)}</p>` : '');
  s.querySelector('.rb').onclick = closeSheet; s.append(...nodes); s.hidden = false; $('#shade').hidden = false; s.scrollTop = 0;
}
function closeSheet() { $('#sheet').hidden = true; $('#shade').hidden = true; }
$('#shade').onclick = closeSheet;
function explain(title, paras) { const x = $('#explain'); x.innerHTML = `<div role="dialog" aria-modal="true" aria-label="${esc(title)}"><i>?</i><h2>${esc(title)}</h2>${paras.map(p => `<p>${esc(p)}</p>`).join('')}<button class="btn wide">Got it</button></div>`; x.hidden = false; x.onclick = e => { if (e.target === x || e.target.closest('.btn')) x.hidden = true; }; }
function act(text, fn, cls = '', dis = false) { const b = el(`<button class="act ${cls}">${esc(text)}</button>`); b.disabled = dis; b.onclick = () => { closeSheet(); fn(); }; return b; }
const size = n => n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.round(n / 1e6) + ' MB';
function cover(pk, v) { return pk == null ? '' : `<img alt="" loading="lazy" src="img/cover/${pk}?v=${v || 0}" onload="this.className='in'" onerror="this.remove()">`; }

// ---------- library ----------
const books = {}; // downloads: pk -> {have,size,state,of,error}
async function loadBooks() { for (const k in books) delete books[k]; for (const l of (await native('books')).split('\n')) { const a = l.split(' '); if (a.length === 4) books[a[0]] = { have: +a[1], size: +a[2], state: a[3], of: (D.meta[a[0]] || {}).count || 0 }; } }
Bus.dl = d => { const b = books[d.pk] || (books[d.pk] = { size: 0 }); if (d.state === 'none') delete books[d.pk]; else { Object.assign(b, { have: d.have, of: d.of, state: d.state, error: d.error }); }
  if (d.state === 'stopped' && d.error) toast('Download stopped: ' + d.error); if (d.state === 'done') { toast((D.meta[d.pk] || {}).title + ' is downloaded'); loadBooks().then(() => S.tab === 'downloads' && render()); }
  document.querySelectorAll(`[data-pk="${d.pk}"] .tag`).forEach(t => { t.innerHTML = tag(d.pk); t.hidden = !t.innerHTML; }); const r = document.querySelector(`[data-dl="${d.pk}"] small`); if (r) r.textContent = dlText(d.pk); };
function tag(pk) { const b = books[pk]; return !b ? '' : b.state === 'done' ? icon('dl') : b.state === 'stopped' ? 'Paused' : Math.floor(b.have / (b.of || 1) * 100) + '%'; }
function dlText(pk) { const b = books[pk] || {}, m = D.meta[pk] || {}; return b.state === 'done' ? m.count + ' pages, ' + size(b.size) : b.state === 'running' ? 'Downloading ' + b.have + ' of ' + b.of : b.state === 'queued' ? 'Waiting, ' + b.have + ' of ' + b.of : 'Stopped at ' + b.have + ' of ' + (b.of || m.count) + (b.error ? '. ' + b.error : ''); }
const nice = f => String(f || '').replace(/\.(cb[zrt7]|pdf|zip|rar)$/i, '');
function remember(b, asked) { // asked = when a fresh list was requested, 0 for a saved list: only fresh lists may change progress
  const m = D.meta[b.pk] = { pk: b.pk, file: b.fileName, title: nice(b.fileName) || b.name || b.seriesName, count: b.pageCount, v: b.mtime, cv: b.coverMtime, rtl: b.readingDirection === 'rtl' }; const p = D.prog[b.pk]; if (!asked) return m; if (!p) { if (b.page || b.finished) D.prog[b.pk] = { page: b.page, pi: 0, fin: b.finished, base: b.page, ts: 1 }; } else if (!p.dirty && (p.ts || 0) < asked && (S.syncedAt || 0) < asked && !(window.Reader && Reader.pk === b.pk)) { if (p.page !== b.page) { p.page = b.page; p.pi = 0; } p.base = b.page; p.fin = b.finished; } return m; }
function comicCard(m) {
  const p = D.prog[m.pk], pct = !p ? 0 : p.fin ? 100 : p.page ? Math.max(3, (p.page + 1) / m.count * 100) : 0, t = tag(m.pk);
  const c = el(`<div class="card" data-pk="${m.pk}"><button class="card go"><div class="cov">${cover(m.pk, m.cv)}<span class="tag" ${t ? '' : 'hidden'}>${t}</span>${pct ? `<div class="pb"><i style="width:${pct}%"></i></div>` : ''}</div><b>${esc(m.title)}</b><small>${p && p.fin ? 'Read' : p && p.page ? (p.page + 1) + ' of ' + m.count : m.count + ' pages'}</small></button><button class="more" aria-label="More">${icon('more')}</button></div>`);
  c.querySelector('.go').onclick = () => Reader.open(m.pk); c.querySelector('.more').onclick = () => comicMenu(m); hold(c.querySelector('.go'), () => comicMenu(m)); return c;
}
function hold(n, fn) { let t; n.addEventListener('contextmenu', e => { e.preventDefault(); }); n.addEventListener('pointerdown', () => { t = setTimeout(() => { fn(); n.addEventListener('click', e => { e.stopImmediatePropagation(); }, { once: true, capture: true }); }, 480); }); for (const k of ['pointerup', 'pointercancel', 'pointerleave', 'pointermove']) n.addEventListener(k, e => { if (k !== 'pointermove' || Math.abs(e.movementY) + Math.abs(e.movementX) > 3) clearTimeout(t); }); }
function startDownload(ms) { for (const m of ms) if (!books[m.pk] || books[m.pk].state === 'stopped') native('download', m.pk, m.count); flush('meta'); toast(ms.length > 1 ? ms.length + ' comics added to downloads' : 'Download started'); }
function comicMenu(m) {
  const b = books[m.pk], p = D.prog[m.pk] || {};
  sheet(m.title, [act(p.page && !p.fin ? 'Continue reading' : 'Read', () => Reader.open(m.pk)), p.page ? act('Read from the start', () => Reader.open(m.pk, 0)) : '',
    !b || b.state === 'stopped' ? act(b ? 'Continue download' : 'Download to this phone', () => startDownload([m])) : '',
    act(p.fin ? 'Mark as unread' : 'Mark as read', () => mark(m, !p.fin)), b ? act(b.state === 'done' ? 'Remove download' : 'Cancel download', async () => { await native('remove', m.pk); delete books[m.pk]; render(); }, 'red') : ''].filter(Boolean), b ? dlText(m.pk) : '');
}
function mark(m, read) { const p = D.prog[m.pk] || (D.prog[m.pk] = { base: 0 }); p.fin = read; p.page = read ? m.count - 1 : 0; p.pi = 0; p.dirty = true; p.due = read; delete p.unread; delete p.hold; p.base = p.base || 0; p.ts = read ? 1 : 0; p.seq = (p.seq || 0) + 1; flush('prog'); checkUser().then(() => push(m.pk)).catch(e => { told = false; tellBlocked(e); }); render(); }

function banner() {
  document.querySelectorAll('.banner').forEach(b => b.remove()); if (S.tab === 'login') return; let b; const n = waiting();
  if (!S.signed) { b = el('<div class="banner"><span>You are signed out. Sign in to browse and sync.</span><button>Sign in</button></div>'); b.lastChild.onclick = () => go('login'); }
  else if (!S.online) { b = el(`<div class="banner"><span>Cannot reach Codex.${n ? ' ' + n + ' waiting to sync.' : ' Downloaded comics still work.'}</span><button>Retry</button></div>`); b.lastChild.onclick = () => { render(); syncAll(); }; }
  const h = $('#lib .head'); if (b && h) h.after(b);
}
function go(tab) { S.tab = tab; render(); }
let renderId = 0;
async function render() {
  const id = ++renderId, L = $('#lib'); $('#tabs').hidden = S.tab === 'login'; document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === (S.tab === 'address' ? 'account' : S.tab)));
  if (S.tab === 'login') return login(L); if (S.tab === 'downloads') return downloads(L); if (S.tab === 'account') return account(L); if (S.tab === 'address') return address(L);
  const f = S.path[S.path.length - 1], key = f ? f.pk : 0, cached = await readJson('dir_' + key, null); if (id !== renderId) return;
  const single = d => !key && d.dirs.length === 1 && !d.books.length;
  if (cached && single(cached)) { S.root = cached.dirs[0]; S.path = [S.root]; return render(); }
  if (S.root && !S.rootSeen && key === S.root.pk) { S.rootSeen = true; listDir(0).then(d => { native('write', 'dir_0', JSON.stringify(d)); if (d.dirs.length !== 1 || d.books.length || d.dirs[0].pk !== S.root.pk) { S.root = null; S.path = []; if (S.tab === 'browse') render(); } }).catch(() => { S.rootSeen = false; }); } // a second library was added
  const asked = Date.now(); if (cached) folder(L, cached, 0); else L.innerHTML = `<div class="head"><h1>${esc(f ? f.name : 'Library')}</h1></div><p class="empty">Loading…</p>`;
  try {
    let d = await listDir(key); if (id !== renderId) return;
    native('write', 'dir_' + key, JSON.stringify(d)); if (single(d)) { S.root = d.dirs[0]; S.path = [S.root]; S.rootSeen = true; return render(); }
    if (JSON.stringify(d) !== JSON.stringify(cached)) folder(L, d, asked); else d.books.forEach(b => remember(b, asked));
    keep('meta'); keep('prog');
  } catch (e) { if (id !== renderId) return; if (!cached) { L.innerHTML = `<div class="head">${S.path.length > (S.root ? 1 : 0) ? `<button class="rb" aria-label="Back">${icon('back')}</button>` : ''}<h1>${esc(f ? f.name : 'Library')}</h1></div><p class="empty">${esc(e.auth ? 'Sign in to see your comics.' : e.message)}</p>`; const k = L.querySelector('.head .rb'); if (k) k.onclick = up; } banner(); }
}
async function listDir(pk) {
  const base = '/browse/folders' + (pk ? '/' + pk : '') + '?page=', a = await api(base + 1), out = { dirs: [], books: [], path: a.breadcrumbs.map(b => b.name).filter(Boolean) };
  const add = x => { for (const c of x.collections) out.dirs.push({ pk: c.pk, name: c.name, n: c.childCount, cover: c.coverPk, cv: c.coverMtime }); for (const b of x.books) out.books.push({ pk: b.pk, fileName: b.fileName, name: b.name, seriesName: b.seriesName, pageCount: b.pageCount, mtime: b.mtime, coverMtime: b.coverMtime, readingDirection: b.readingDirection, page: b.page || 0, finished: !!b.finished }); };
  add(a); for (let i = 2; i <= a.numPages; i++) add(await api(base + i)); return out;
}
function up() { const min = S.root ? 1 : 0; if (S.path.length > min) { S.path.pop(); render().then(() => { $('#lib').scrollTop = S.back || 0; }); return true; } return false; }
// sorted on this phone: asking Codex for another order would also change it in the browser. Codex numbers comics and folders as it adds them, so pk stands for the time added
const SORTS = { codex: 'Same as Codex', az: 'Name, A to Z', za: 'Name, Z to A', newest: 'Newest added', oldest: 'Oldest added', unread: 'Unread first', long: 'Most pages', short: 'Fewest pages' };
function sorted(l, how, name, dirs) { // l = comics as remembered, or folders. Folders have no pages or read state, so they go by name there
  const az = (a, b) => name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: 'base' }) || a.pk - b.pk, state = m => { const p = D.prog[m.pk]; return !p ? 1 : p.fin ? 2 : p.page ? 0 : 1; };
  const by = { az, za: (a, b) => az(b, a), newest: (a, b) => b.pk - a.pk, oldest: (a, b) => a.pk - b.pk, unread: (a, b) => state(a) - state(b) || az(a, b), long: (a, b) => b.count - a.count || az(a, b), short: (a, b) => a.count - b.count || az(a, b) };
  const f = dirs && !/^(az|za|newest|oldest)$/.test(how) ? how === 'codex' ? null : az : by[how]; return f ? l.slice().sort(f) : l;
}
function sortMenu() { sheet('Sort by', Object.keys(SORTS).map(k => { const on = k === (SORTS[D.set.sort] ? D.set.sort : 'codex'), b = act(SORTS[k], () => { D.set.sort = k; keep('set'); $('#lib').dataset.key = ''; $('#lib').scrollTop = 0; render(); }, on ? 'on' : ''); b.setAttribute('aria-pressed', on); if (on) b.append(el(icon('ok'))); return b; }), 'Used in every folder, also offline'); }
function folder(L, d, asked) {
  const f = S.path[S.path.length - 1], deep = S.path.length > (S.root ? 1 : 0), y = L.dataset.key === String(f && f.pk) ? L.scrollTop : 0; L.dataset.key = String(f && f.pk);
  L.innerHTML = `<div class="head">${deep ? `<button class="rb" aria-label="Back">${icon('back')}</button>` : ''}<h1>${esc(deep ? f.name : 'Library')}</h1>${d.books.length + d.dirs.length > 1 ? `<button class="rb" id="f-sort" aria-label="Sort">${icon('sort')}</button>` : ''}${deep && d.books.length ? `<button class="rb" id="f-dl" aria-label="Download all">${icon('dl')}</button>` : ''}</div>` + (deep && d.path.length > 2 ? `<p class="crumb">${esc(d.path.slice(1, -1).join(' / '))}</p>` : '');
  const ms = sorted(d.books.map(b => remember(b, asked)), D.set.sort, m => m.title); banner(); if ($('#f-sort')) $('#f-sort').onclick = sortMenu;
  if (deep) L.querySelector('.head .rb').onclick = up;
  if ($('#f-dl')) $('#f-dl').onclick = () => { const l = ms.filter(m => !books[m.pk] || books[m.pk].state === 'stopped'); l.length ? sheet('Download this folder?', [act('Download ' + l.length + (l.length > 1 ? ' comics' : ' comic'), () => startDownload(l))], f.name) : toast('This folder is already downloaded'); };
  if (!deep) { const r = recent(); if (r.length) { L.append(el('<h3>Continue reading</h3>')); const s = el('<div class="strip"></div>'); s.append(...r.map(comicCard)); L.append(s); if (d.dirs.length) L.append(el('<h3>Folders</h3>')); } }
  const g = el('<div class="cards"></div>');
  for (const x of sorted(d.dirs, D.set.sort, x => x.name, true)) { const c = el(`<button class="card folder"><div class="cov">${cover(x.cover, x.cv)}</div><b>${esc(x.name)}</b><small>${x.n} ${x.n === 1 ? 'item' : 'items'}</small></button>`); c.onclick = () => { S.back = L.scrollTop; S.path.push(x); L.scrollTop = 0; render(); }; g.append(c); }
  L.append(g); if (ms.length) { let h = g; if (d.dirs.length) { L.append(el('<h3>Comics</h3>')); h = el('<div class="cards"></div>'); L.append(h); } h.append(...ms.map(comicCard)); }
  if (!d.dirs.length && !ms.length) L.append(el('<p class="empty">This folder is empty, or a filter is on in Codex.</p>')); L.scrollTop = y;
}
const recent = () => Object.keys(D.prog).filter(k => D.prog[k].ts > 1 && !D.prog[k].fin && D.meta[k]).sort((a, b) => D.prog[b].ts - D.prog[a].ts).slice(0, 12).map(k => D.meta[k]);
function downloads(L) {
  L.innerHTML = '<div class="head"><h1>Downloads</h1></div>'; L.dataset.key = ''; banner(); const ks = Object.keys(books).filter(k => D.meta[k]).sort((a, b) => D.meta[a].title.localeCompare(D.meta[b].title, undefined, { numeric: true }));
  if (!ks.length) return L.append(el('<p class="empty">Nothing downloaded yet. Open the menu on a comic, or use the download button in a folder.</p>'));
  L.append(el(`<p class="crumb">${ks.length} ${ks.length > 1 ? 'comics' : 'comic'}, ${size(ks.reduce((s, k) => s + (books[k].size || 0), 0))}</p>`));
  for (const k of ks) { const m = D.meta[k], r = el(`<div class="item" data-dl="${k}"><div class="cov">${cover(k, m.cv)}</div><span>${esc(m.title)}<small>${esc(dlText(k))}</small></span><button class="rb" aria-label="More">${icon('more')}</button></div>`); r.children[0].onclick = r.children[1].onclick = () => Reader.open(+k); r.children[2].onclick = () => comicMenu(m); L.append(r); }
}
// ---------- two addresses of the same Codex ----------
const host = u => String(u || '').replace(/^https?:\/\//i, '');
async function addresses() { const [on, ...l] = (await native('addresses')).split('\n'); return { on: +on, list: l }; }
async function useAddress(i, url) {
  try { await native('use', i); } catch (e) { toast('Could not switch. ' + e.message); return; }
  S.online = true; authAt = 0; render(); toast('Now using ' + host(url)); checkUser().then(() => { native('resume'); syncAll(); }).catch(() => banner());
}
async function address(L) {
  const { list } = await addresses(), had = list[1]; if (S.tab !== 'address') return; L.dataset.key = '';
  L.innerHTML = `<div class="head"><button class="rb" aria-label="Back">${icon('back')}</button><h1>Second address</h1></div><p class="crumb">Another address for the same Codex server, such as one for outside your home. Your sign in, downloads and progress stay the same.</p><form><label class="f">Server address<input name="u" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="https://codex.example.com" value="${esc(had)}"></label><p class="err" role="alert"></p><button class="btn wide" style="margin-top:0">Save</button></form>`;
  const f = L.querySelector('form'), er = L.querySelector('.err'), b = f.querySelector('.btn'); L.querySelector('.rb').onclick = () => go('account');
  const done = t => { toast(t); if (S.tab === 'address') go('account'); };
  if (had) { const x = el('<button class="btn ghost wide" type="button">Remove this address</button>'); x.onclick = async () => { await native('second', ''); authAt = 0; done('Second address removed'); }; f.after(x); }
  f.onsubmit = async e => { e.preventDefault(); const u = f.u.value.trim(); er.textContent = ''; if (!u) { er.textContent = 'Fill in the address.'; return; } document.activeElement.blur(); b.disabled = true; b.textContent = 'Checking…';
    let m = '', net = false; try { m = await native('second', u); } catch (x) { m = x.message; net = true; } b.disabled = false; b.textContent = 'Save'; if (!m) return done('Second address saved'); if (S.tab !== 'address') return; er.textContent = m;
    if (net) sheet('Save without checking?', [act('Save anyway', async () => { try { const t = await native('second', u, 'unchecked'); if (t) er.textContent = t; else done('Second address saved'); } catch (x) { er.textContent = x.message; } })], m + ' An address for outside can be unreachable from your home Wi-Fi.'); };
}
async function account(L) {
  const ad = await addresses(), n = waiting(); if (S.tab !== 'account') return; const by = Object.values(books).reduce((s, b) => s + (b.size || 0), 0);
  L.innerHTML = `<div class="head"><h1>Account</h1></div><h3>Server address</h3><div id="a-srv"></div><div class="item"><span>Signed in as<small>${esc(S.signed ? S.user || (await readJson('user', '')) || 'your account' : 'not signed in')}</small></span></div><div class="item"><span>Reading progress<small>${n ? n + ' waiting to sync' : 'All synced'}</small></span><button class="btn ghost" id="a-sync">Sync now</button></div><div class="item"><span>Downloads<small>${size(by)}</small></span></div><div class="item"><span>Temporary pages<small>Pages kept from streaming, up to 700 MB</small></span><button class="btn ghost" id="a-clear">Clear</button></div>`;
  ad.list.forEach((u, i) => { if (!u) return; const on = i + 1 === ad.on, r = el(`<button class="srv ${on ? 'on' : ''}" aria-pressed="${on}"><span>${esc(host(u))}<small>${on ? 'In use' : 'Tap to switch'}</small></span>${on ? icon('ok') : ''}</button>`); if (!on) r.onclick = () => useAddress(i + 1, u); $('#a-srv').append(r); });
  if (ad.list[0]) { const r = el(`<button class="btn ghost wide" style="margin:0 0 6px">${ad.list[1] ? 'Edit second address' : 'Add a second address'}</button>`); r.onclick = () => S.signed ? go('address') : toast('Sign in first'); $('#a-srv').append(r); }
  L.dataset.key = ''; banner(); $('#a-sync').onclick = () => syncAll(true); $('#a-clear').onclick = async () => { toast(size(+(await native('clearcache'))) + ' cleared'); };
  const b = el('<button class="btn ghost wide">Change server or sign in again</button>'), o = el('<button class="btn ghost wide">Sign out</button>'); b.onclick = () => go('login'); o.onclick = () => sheet('Sign out?', [act('Sign out', async () => { await native('logout'); authAt = 0; S.signed = false; go('login'); }, 'red')], n ? n + ' comics have progress that is not synced yet. It stays on this phone and syncs when you sign in again.' : 'Your downloads stay on this phone.'); L.append(b); if (S.signed) L.append(o);
}
async function login(L) {
  const srv = await native('server'); L.dataset.key = '';
  L.innerHTML = `<div class="head"><h1>Connect to Codex</h1></div><p class="crumb">Use the same address and account as in your browser.</p><form><label class="f">Server address<input name="u" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="192.168.1.10:9810" value="${esc(srv)}"></label><label class="f">Username<input name="n" autocapitalize="off" autocomplete="username" spellcheck="false"></label><label class="f">Password<input name="p" type="password" autocomplete="current-password"></label><p class="err" role="alert"></p><button class="btn wide" style="margin-top:0">Connect</button></form>`;
  const f = L.querySelector('form'), er = L.querySelector('.err');
  if (srv) { const c = el(`<button class="btn ghost wide" type="button">Back to the app</button>`); c.onclick = () => go('browse'); f.after(c); }
  f.onsubmit = async e => { e.preventDefault(); const b = f.querySelector('.btn'); er.textContent = ''; if (!f.u.value.trim() || !f.n.value.trim() || !f.p.value) { er.textContent = 'Fill in all three fields.'; return; } document.activeElement.blur(); b.disabled = true; b.textContent = 'Connecting…';
    let m; try { m = await native('login', f.u.value, f.n.value.trim() + '\n' + f.p.value); } catch (x) { m = x.message; } b.disabled = false; b.textContent = 'Connect'; if (m) { er.textContent = m; return; }
    S.user = f.n.value.trim(); native('write', 'user', JSON.stringify(S.user)); S.signed = S.online = true; authAt = 0; S.path = []; S.root = null; go('browse'); syncAll(); };
}

$('#tabs').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.tab === S.tab && S.tab === 'browse') { S.path = S.root ? [S.root] : []; $('#lib').scrollTop = 0; } go(b.dataset.tab); };
Bus.back = () => { if (!$('#explain').hidden) $('#explain').hidden = true; else if (!$('#sheet').hidden) closeSheet(); else if (!$('#pages').hidden) $('#pages').hidden = true; else if (!$('#reader').hidden) Reader.back(); else if (S.tab === 'login' && S.signed) native('server').then(s => s ? go('browse') : Native.leave()); else if (S.tab === 'address') go('account'); else if (S.tab !== 'browse') go('browse'); else if (!up()) Native.leave(); };
Bus.resume = () => { authAt = 0; syncAll(); if (window.Reader && Reader.pk) Reader.resumed(); };
Bus.pause = () => { flushAll(); };
setInterval(() => { if (waiting() && document.visibilityState === 'visible') syncAll(); }, 45000);

window.addEventListener('load', async () => {
  Bus.insets(Native.insets()); const [set, prog, meta, rtl, user, srv] = await Promise.all([readJson('set', {}), readJson('prog', {}), readJson('meta', {}), readJson('rtl', {}), readJson('user', ''), native('server')]);
  Object.assign(D.set, set); D.prog = prog; D.meta = meta; D.rtl = rtl; S.user = user; await loadBooks(); go(srv ? 'browse' : 'login'); if (srv) { checkUser().catch(() => banner()); native('resume'); syncAll(); }
});
