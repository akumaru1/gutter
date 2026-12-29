/* Panel detection. Pure JS: input RGBA pixels of a page, output panel boxes in 0..1 page units.
   1. find the page background (gutters) by flooding in from the page edges
   2. collect straight border evidence (black frame lines and gutter edges)
   3. build rectangles from that evidence, front-most first, then partly hidden (overlapped) ones
   4. use leftover shapes (slanted panels), attach balloons that stick out
   5. if the result does not explain the page, return ok:false and the reader shows the full page */
(function (root) {
'use strict';
const LONG = 1100;

function detect(rgba, W, H, opt) {
  opt = opt || {};
  const n = W * H, lum = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) lum[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  let best = null;
  for (const bg of bgCandidates(rgba, W, H)) {
    const r = attempt(rgba, lum, W, H, bg);
    if (r && (!best || r.score > best.score)) best = r;
  }
  if (!best || !best.ok) return { ok: false, panels: [], why: best ? best.why : 'no background' };
  const ps = order(best.rects, !!opt.rtl).map(r => [r[0] / W, r[1] / H, (r[2] + 1) / W, (r[3] + 1) / H].map(v => Math.min(1, Math.max(0, Math.round(v * 1e4) / 1e4))));
  return { ok: true, panels: ps, score: best.score };
}

function bgCandidates(px, W, H) {
  const cnt = new Map(); let total = 0;
  const add = (x, y) => { const i = (y * W + x) * 4, k = (px[i] >> 4) << 8 | (px[i + 1] >> 4) << 4 | px[i + 2] >> 4; const c = cnt.get(k) || [0, 0, 0, 0]; c[0]++; c[1] += px[i]; c[2] += px[i + 1]; c[3] += px[i + 2]; cnt.set(k, c); total++; };
  for (let x = 0; x < W; x += 2) for (const y of [2, 5, H - 6, H - 3]) add(x, y);
  for (let y = 0; y < H; y += 2) for (const x of [2, 5, W - 6, W - 3]) add(x, y);
  const out = [];
  const push = c => { if (!out.some(o => Math.abs(o[0] - c[0]) + Math.abs(o[1] - c[1]) + Math.abs(o[2] - c[2]) < 45)) out.push(c); };
  const top = [...cnt.values()].sort((a, b) => b[0] - a[0])[0];
  if (top && top[0] > total * 0.3) push([top[1] / top[0], top[2] / top[0], top[3] / top[0]]);
  push([254, 254, 254]); push([2, 2, 2]);
  return out;
}

function attempt(px, lum, W, H, bg) {
  const n = W * H, tol = 26;
  const like = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4)
    if (Math.abs(px[j] - bg[0]) < tol && Math.abs(px[j + 1] - bg[1]) < tol && Math.abs(px[j + 2] - bg[2]) < tol) like[i] = 1;
  // flood from the edges
  const mask = new Uint8Array(n), st = new Int32Array(n); let sp = 0;
  const seed = i => { if (like[i] && !mask[i]) { mask[i] = 1; st[sp++] = i; } };
  for (let x = 0; x < W; x++) { seed(x); seed(W + x); seed((H - 1) * W + x); seed((H - 2) * W + x); }
  for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + 1); seed(y * W + W - 1); seed(y * W + W - 2); }
  while (sp) {
    const i = st[--sp], x = i % W;
    if (x > 0) seed(i - 1); if (x < W - 1) seed(i + 1); if (i >= W) seed(i - W); if (i < n - W) seed(i + W);
  }
  let nb = 0; for (let i = 0; i < n; i++) nb += mask[i];
  if (nb > n * 0.93) return { ok: false, score: 0, why: 'almost empty page' };
  if (nb < n * 0.004) return { ok: false, score: 0, why: 'no gutters' };
  const inkArea = n - nb, dark = bg[0] + bg[1] + bg[2] < 150 ? 22 : 80;
  const minW = W * 0.08, minH = H * 0.045;

  // evidence: 0 none, 1 dark only, 2 strong. V = vertical lines, Hh = horizontal lines
  const V = evidence(lum, mask, W, H, true, dark), Hz = evidence(lum, mask, W, H, false, dark);
  const xs = lines(V, W, H, minH * 1.0), ys = lines(Hz, H, W, minW * 1.0);
  const pV = prefix(V, W, H), pH = prefix(Hz, H, W);           // pV.any[x*(H+1)+y]
  const rV = prefix(V.raw, W, H), rH = prefix(Hz.raw, H, W);
  const ink = integral(mask, W, H);                              // counts background pixels
  const bgFrac = (x0, y0, x1, y1) => ink(x0, y0, x1, y1) / ((x1 - x0 + 1) * (y1 - y0 + 1));

  const blobs = components(mask.map(v => v ? 0 : 1), W, H).filter(c => c.n > n * 0.02);
  const holdsSeveral = r => blobs.filter(b => b.x0 >= r[0] - 6 && b.x1 <= r[2] + 6 && b.y0 >= r[1] - 6 && b.y1 <= r[3] + 6).length > 1;
  function trim(r) { // do not include a strip of gutter at the sides
    r = r.slice(); const mx = W * 0.06, my = H * 0.05;
    for (let k = 0; k < mx && bgFrac(r[0] + 2, r[1] + 4, r[0] + 3, r[3] - 4) > 0.7; k++) r[0]++;
    for (let k = 0; k < mx && bgFrac(r[2] - 3, r[1] + 4, r[2] - 2, r[3] - 4) > 0.7; k++) r[2]--;
    for (let k = 0; k < my && bgFrac(r[0] + 4, r[1] + 2, r[2] - 4, r[1] + 3) > 0.7; k++) r[1]++;
    for (let k = 0; k < my && bgFrac(r[0] + 4, r[3] - 3, r[2] - 4, r[3] - 2) > 0.7; k++) r[3]--;
    return r;
  }
  const accepted = [];
  const hiddenRuns = (vert, pos, a, b) => { // parts of a side that lie under accepted panels
    const runs = [];
    for (const r of accepted) {
      const lo = vert ? r[0] - 3 : r[1] - 3, hi = vert ? r[2] + 3 : r[3] + 3;
      if (pos >= lo && pos <= hi) { const s = Math.max(a, (vert ? r[1] : r[0]) - 3), e = Math.min(b, (vert ? r[3] : r[2]) + 3); if (e >= s) runs.push([s, e]); }
    }
    return runs;
  };
  function side(vert, pos, a, b, occl, raw) {
    const P = raw ? (vert ? rV : rH) : vert ? pV : pH, L = P.len + 1, base = pos * L;
    let vis = b - a + 1, any = P.any[base + b + 1] - P.any[base + a], str = P.str[base + b + 1] - P.str[base + a];
    const full = vis;
    if (occl) {
      const runs = hiddenRuns(vert, pos, a, b).sort((p, q) => p[0] - q[0]); let cur = a - 1;
      for (const [s0, e] of runs) { const s = Math.max(s0, cur + 1); if (e < s) continue; vis -= e - s + 1; any -= P.any[base + e + 1] - P.any[base + s]; str -= P.str[base + e + 1] - P.str[base + s]; cur = e; }
    }
    if (vis <= 0) return { v: 0, any: 0, str: 0 };
    return { v: vis / full, any: any / vis, str: str / vis };
  }
  function crisp(vert, pos, a, b, occl) { // a real frame line: unbroken and straight without any tolerance
    for (let p = Math.max(0, pos - 2); p <= pos + 2 && p < (vert ? W : H); p++) { const q = side(vert, p, a, b, occl, true); if (q.v > 0.35 && q.any > 0.985 && q.str > 0.72) return true; }
    return false;
  }
  const good = s => s.any >= 0.84 && s.str >= 0.5;
  function divided(x0, y0, x1, y1, occl) { // a full frame line or a gutter runs through it, so it is several panels
    const mx = Math.max(10, (x1 - x0) * 0.07), my = Math.max(10, (y1 - y0) * 0.07);
    for (const x of xs) if (x > x0 + mx && x < x1 - mx && crisp(true, x, y0 + 4, y1 - 4, occl)) return true;
    for (const y of ys) if (y > y0 + my && y < y1 - my && crisp(false, y, x0 + 4, x1 - 4, occl)) return true;
    if (occl) return false;
    for (let x = Math.ceil(x0 + mx); x < x1 - mx; x += 2) if (bgFrac(x, y0 + 4, x + 1, y1 - 4) > 0.8) return true;
    for (let y = Math.ceil(y0 + my); y < y1 - my; y += 2) if (bgFrac(x0 + 4, y, x1 - 4, y + 1) > 0.8) return true;
    return false;
  }
  // front-most rectangles: all four sides visible
  const cand = [];
  for (let a = 0; a < xs.length; a++) for (let b = a + 1; b < xs.length; b++) {
    const x0 = xs[a], x1 = xs[b]; if (x1 - x0 < minW) continue;
    for (let c = 0; c < ys.length; c++) {
      const y0 = ys[c]; const t = side(false, y0, x0, x1); if (!good(t)) continue;
      for (let d = c + 1; d < ys.length; d++) {
        const y1 = ys[d]; if (y1 - y0 < minH) continue;
        const u = side(false, y1, x0, x1); if (!good(u)) continue;
        const l = side(true, x0, y0, y1); if (!good(l)) continue;
        const r = side(true, x1, y0, y1); if (!good(r)) continue;
        if (bgFrac(x0, y0, x1, y1) > 0.25) continue;
        const tr = trim([x0, y0, x1, y1]);
        if (tr[2] - tr[0] < minW || tr[3] - tr[1] < minH || holdsSeveral(tr) || divided(tr[0], tr[1], tr[2], tr[3])) continue;
        cand.push({ r: tr, q: t.any + u.any + l.any + r.any + t.str + u.str + l.str + r.str });
      }
    }
  }
  cand.sort((p, q) => area(q.r) - area(p.r));
  const uniq = [];
  for (const c of cand) { const k = uniq.findIndex(u => iou(u.r, c.r) > 0.8); if (k < 0) uniq.push(c); else if (c.q > uniq[k].q + 0.15) uniq[k] = c; }
  const shared = (a, b) => a.filter((v, i) => Math.abs(v - b[i]) < 9).length;
  uniq.sort((p, q) => area(q.r) - area(p.r));
  // a big rectangle with gutter inside that holds several good ones is a group of panels, not a panel
  const gutterBetween = (a, b) => {
    const y0 = Math.max(a[1], b[1]), y1 = Math.min(a[3], b[3]), x0 = Math.max(a[0], b[0]), x1 = Math.min(a[2], b[2]);
    if (y1 - y0 > minH * 0.8) { const l = Math.min(a[2], b[2]), r = Math.max(a[0], b[0]), m = (l + r) >> 1; if (r - l > 2 && r - l < W * 0.12 && bgFrac(m, y0 + 2, m, y1 - 2) > 0.75) return true; }
    if (x1 - x0 > minW * 0.8) { const t = Math.min(a[3], b[3]), d = Math.max(a[1], b[1]), m = (t + d) >> 1; if (d - t > 2 && d - t < H * 0.1 && bgFrac(x0 + 2, m, x1 - 2, m) > 0.75) return true; }
    return false;
  };
  const group = c => {
    const kids = uniq.filter(u => u.q > 7.35 && area(u.r) < area(c.r) * 0.85 && inter(u.r, c.r) > area(u.r) * 0.9);
    for (let i = 0; i < kids.length; i++) for (let j = 0; j < i; j++) if (gutterBetween(kids[i].r, kids[j].r)) return true;
    return false;
  };
  // a loosely framed rectangle loses to a much cleaner big one inside it
  const beaten = c => uniq.some(u => u !== c && u.q > 7.8 && c.q < u.q - 0.35 && area(u.r) > area(c.r) * 0.25 && inter(u.r, c.r) > area(u.r) * 0.92 && shared(u.r, c.r) > 1);
  const pool = uniq.filter(c => !group(c) && !beaten(c));
  const take = (min, clear) => {
    for (const c of pool) {
      if (c.q < min || accepted.includes(c.r)) continue;
      const a = area(c.r), hits = accepted.filter(r => inter(r, c.r) > (clear ? 0.12 : 0.3) * Math.min(a, area(r)));
      if (!hits.length) { accepted.push(c.r); continue; }
      // the only allowed heavy overlap is a clear inset inside one bigger panel
      if (hits.length === 1 && inter(hits[0], c.r) > a * 0.95 && a > n * 0.03 && a < area(hits[0]) * 0.6 && c.q > 7.4 && shared(hits[0], c.r) < 2 && !flat(lum, c.r, W)) accepted.push(c.r);
    }
  };
  take(7.1, false);

  const leftover = () => {
    const left = new Uint8Array(n); for (let i = 0; i < n; i++) left[i] = mask[i] ? 0 : 1;
    for (const r of accepted) for (let y = Math.max(0, r[1] - 3); y <= Math.min(H - 1, r[3] + 3); y++) left.fill(0, y * W + Math.max(0, r[0] - 3), y * W + Math.min(W - 1, r[2] + 3) + 1);
    return components(left, W, H).filter(c => c.n >= n * 0.0004);
  };
  // partly hidden rectangles
  for (let round = 0; round < 6 && accepted.length; round++) {
    let bestR = null, bestGain = n * 0.012;
    const px = xs.slice(), py = ys.slice(), add = (l, v) => { if (!l.some(q => Math.abs(q - v) < 3)) l.push(v); };
    for (const c of leftover()) if (c.n > bestGain) { add(px, c.x0); add(px, c.x1); add(py, c.y0); add(py, c.y1); } // short visible corners
    px.sort((a, b) => a - b); py.sort((a, b) => a - b);
    for (let a = 0; a < px.length; a++) for (let b = a + 1; b < px.length; b++) {
      const x0 = px[a], x1 = px[b]; if (x1 - x0 < minW) continue;
      for (let c = 0; c < py.length; c++) for (let d = c + 1; d < py.length; d++) {
        const y0 = py[c], y1 = py[d]; if (y1 - y0 < minH || (x1 - x0) * (y1 - y0) < bestGain) continue;
        let vis = 0, hid = 0, gone = 0, bad = false;
        for (const [v, p, s, e] of [[false, y0, x0, x1], [false, y1, x0, x1], [true, x0, y0, y1], [true, x1, y0, y1]]) {
          const q = side(v, p, s, e, true); if (q.v < 0.99) hid++;
          if (q.v < 0.07) { hid++; if (++gone > 1) { bad = true; break; } continue; } if (!good(q)) { bad = true; break; } vis += q.v;
        }
        if (bad || !hid || vis < 1.7) continue;
        const R = [x0, y0, x1, y1];
        if (accepted.some(r => iou(r, R) > 0.6 || inter(r, R) > area(R) * 0.8)) continue;
        const g = visibleArea(R, accepted, mask, W); // [ink, background] outside accepted panels
        if (holdsSeveral(R)) continue;
        if (g[1] > (g[0] + g[1]) * 0.12 || g[0] < bestGain || divided(x0, y0, x1, y1, true)) continue;
        bestGain = g[0]; bestR = R;
      }
    }
    if (!bestR) break; accepted.push(bestR);
  }

  take(6.2, true);
  // leftovers: slanted panels, balloons across gutters
  const shaped = []; let lost = 0, unsure = false;
  for (const c of leftover()) if (c.n >= n * 0.022) { // rectangles do not explain this shape: use the outline of the whole shape
    const b = blobs.find(b => c.x0 >= b.x0 && c.x1 <= b.x1 && c.y0 >= b.y0 && c.y1 <= b.y1 && !b.done); if (!b) continue;
    b.done = true; const box = [b.x0, b.y0, b.x1, b.y1]; let cut = 0;
    for (let i = accepted.length - 1; i >= 0; i--) if (inter(accepted[i], box) > area(accepted[i]) * 0.8 && b.n > area(accepted[i]) * 0.9) { const u = uniq.find(u => u.r === accepted[i]); if ((u && u.q > 7.75 && !flat(lum, u.r, W))) unsure = true; accepted.splice(i, 1); }
    if (b.n > area(box) * 0.6 && box[2] - box[0] >= minW && box[3] - box[1] >= minH) { shaped.push(box); accepted.push(box); }
  }
  for (const c of leftover()) { // attach a small piece to the panel it touches
    let bi = -1, bd = 1e9; accepted.forEach((r, i) => { const dx = Math.max(0, r[0] - c.x1, c.x0 - r[2]), dy = Math.max(0, r[1] - c.y1, c.y0 - r[3]); if (dx + dy < bd) { bd = dx + dy; bi = i; } });
    if (bi >= 0 && bd < 14 && c.n < n * 0.022) {
      const r = accepted[bi], g = [Math.min(r[0], c.x0), Math.min(r[1], c.y0), Math.max(r[2], c.x1), Math.max(r[3], c.y1)];
      if (area(g) - area(r) < n * 0.05) { r[0] = g[0]; r[1] = g[1]; r[2] = g[2]; r[3] = g[3]; continue; }
    }
    lost += c.n;
  }
  for (const b of shaped) for (const r of accepted) if (r !== b && inter(r, b) > Math.min(area(r), area(b)) * 0.45) unsure = true;
  accepted.forEach((r, i) => { // a panel mostly covered by others means the reading is doubtful
    let cov = 0; accepted.forEach((q, j) => { if (i !== j) cov += inter(r, q); });
    if (cov > area(r) * 0.62 && !accepted.some((q, j) => j !== i && inter(q, r) > area(r) * 0.95 && area(r) < area(q) * 0.6)) unsure = true;
  });
  const cover = 1 - lost / inkArea;
  let why = '';
  if (!accepted.length) why = 'no panels';
  else if (unsure) why = 'mixed shapes';
  else if (accepted.length > 16) why = 'too many';
  else if (cover < 0.9) why = 'page not explained ' + cover.toFixed(2);
  else if (accepted.length === 1) why = 'single panel';
  // slanted boxes that cover each other too much are not useful
  for (let i = 0; i < shaped.length && !why; i++) for (const r of accepted) if (r !== shaped[i] && inter(r, shaped[i]) > Math.min(area(r), area(shaped[i])) * 0.5) why = 'shapes overlap';
  return { ok: !why, why, rects: accepted, score: (why ? 0 : 1) + cover * 0.5 + Math.min(accepted.length, 9) * 0.03 + Math.min(nb / n, 0.3) * 4 };
}

function evidence(lum, mask, W, H, vert, dark) {
  const n = W * H, raw = new Uint8Array(n), step = vert ? 1 : W, L = vert ? W : H, D = 6;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, p = vert ? x : y; let e = 0;
    if (p < 2 || p >= L - 2) { if (!mask[i]) e = 2; }
    else {
      if (mask[i - step] !== mask[i + step] || mask[i - 2 * step] !== mask[i + 2 * step]) e = 2;
      else if (dark > 50 && lum[i] < 125 && p >= 4 && p < L - 4 && lum[i - 4 * step] > lum[i] + 38 && lum[i + 4 * step] > lum[i] + 38) e = 2; // thin line, softened by scaling
      else if (lum[i] < dark) { e = 1; if (p >= D && p < L - D && (lum[i - D * step] > lum[i] + 34 || lum[i + D * step] > lum[i] + 34)) e = 2; }
    }
    raw[i] = e;
  }
  const out = new Uint8Array(n); // tolerate slightly crooked scans
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, p = vert ? x : y; let m = raw[i];
    for (let k = 1; k <= 2 && m < 2; k++) { if (p >= k && raw[i - k * step] > m) m = raw[i - k * step]; if (p < L - k && raw[i + k * step] > m) m = raw[i + k * step]; }
    out[i] = m;
  }
  out.vert = vert; raw.vert = vert; out.raw = raw; return out;
}
function lines(E, L, M, minLen) { // positions that hold a long straight run
  const vert = E.vert, W = vert ? L : M, sc = new Float32Array(L);
  for (let p = 0; p < L; p++) {
    let run = 0, gap = 0, best = 0, str = 0;
    for (let q = 0; q < M; q++) {
      const e = E[vert ? q * W + p : p * W + q];
      if (e) { run++; if (e === 2) str++; gap = 0; if (str > run * 0.55 && run > best) best = run; }
      else if (++gap > 4) { run = 0; str = 0; }
    }
    sc[p] = best;
  }
  const c = [], used = new Uint8Array(L), idx = [...sc.keys()].filter(p => sc[p] >= minLen).sort((a, b) => sc[b] - sc[a]);
  const mid = p => { let a = p, b = p; while (a > 0 && sc[a - 1] >= sc[p] * 0.985 && p - a < 6) a--; while (b < L - 1 && sc[b + 1] >= sc[p] * 0.985 && b - p < 6) b++; return (a + b) >> 1; };
  for (const p of idx) { if (used[p]) continue; const m = mid(p); c.push(m); for (let k = Math.max(0, m - 5); k <= Math.min(L - 1, m + 5); k++) used[k] = 1; used[p] = 1; if (c.length >= 34) break; }
  return c.sort((a, b) => a - b);
}
function prefix(E, L, M) {
  const vert = E.vert, W = vert ? L : M, S = M + 1, any = new Int32Array(L * S), str = new Int32Array(L * S);
  for (let p = 0; p < L; p++) for (let q = 0; q < M; q++) { const e = E[vert ? q * W + p : p * W + q], b = p * S + q; any[b + 1] = any[b] + (e ? 1 : 0); str[b + 1] = str[b] + (e === 2 ? 1 : 0); }
  return { any, str, len: M };
}
function integral(m, W, H) {
  const S = W + 1, I = new Int32Array(S * (H + 1));
  for (let y = 0; y < H; y++) { let r = 0; for (let x = 0; x < W; x++) { r += m[y * W + x]; I[(y + 1) * S + x + 1] = I[y * S + x + 1] + r; } }
  return (x0, y0, x1, y1) => I[(y1 + 1) * S + x1 + 1] - I[y0 * S + x1 + 1] - I[(y1 + 1) * S + x0] + I[y0 * S + x0];
}
function visibleArea(R, acc, mask, W) {
  let ink = 0, bg = 0; const hit = acc.filter(r => inter(r, R) > 0);
  for (let y = R[1] + 1; y < R[3]; y += 3) for (let x = R[0] + 1; x < R[2]; x += 3) {
    let h = false; for (const r of hit) if (x >= r[0] - 2 && x <= r[2] + 2 && y >= r[1] - 2 && y <= r[3] + 2) { h = true; break; }
    if (!h) { if (mask[y * W + x]) bg++; else ink++; }
  }
  return [ink * 9, bg * 9];
}
function components(m, W, H) {
  const out = [], st = new Int32Array(W * H);
  for (let s = 0; s < m.length; s++) if (m[s]) {
    let sp = 0; st[sp++] = s; m[s] = 0; const c = { n: 0, x0: W, y0: H, x1: 0, y1: 0 };
    while (sp) {
      const i = st[--sp], x = i % W, y = (i / W) | 0; c.n++;
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      if (x > 0 && m[i - 1]) { m[i - 1] = 0; st[sp++] = i - 1; } if (x < W - 1 && m[i + 1]) { m[i + 1] = 0; st[sp++] = i + 1; }
      if (y > 0 && m[i - W]) { m[i - W] = 0; st[sp++] = i - W; } if (y < H - 1 && m[i + W]) { m[i + W] = 0; st[sp++] = i + W; }
    }
    out.push(c);
  }
  return out;
}
function flat(lum, r, W) { // caption boxes: mostly one tone
  const h = new Int32Array(16); let t = 0;
  for (let y = r[1] + 6; y < r[3] - 5; y += 2) for (let x = r[0] + 6; x < r[2] - 5; x += 2) { h[lum[y * W + x] >> 4]++; t++; }
  let m = 0; for (let i = 0; i < 15; i++) m = Math.max(m, h[i] + h[i + 1]);
  return m > t * 0.62;
}
const area = r => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
const inter = (a, b) => area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
const iou = (a, b) => { const i = inter(a, b); return i / (area(a) + area(b) - i || 1); };

function order(rs, rtl) { // reading order: same row -> left to right (or right to left), otherwise top to bottom
  const before = (a, b) => {
    const ov = Math.min(a[3], b[3]) - Math.max(a[1], b[1]), mh = Math.min(a[3] - a[1], b[3] - b[1]);
    if (ov > mh * 0.4) {
      if (inter(a, b) > Math.min(area(a), area(b)) * 0.85) return area(a) > area(b); // big panel before its inset
      return rtl ? a[2] + a[0] > b[2] + b[0] : a[0] + a[2] < b[0] + b[2];
    }
    return a[1] + a[3] < b[1] + b[3];
  };
  const rest = rs.slice().sort((a, b) => a[1] - b[1] || a[0] - b[0]), out = [];
  while (rest.length) { let k = rest.findIndex(a => rest.every(b => a === b || before(a, b) || !before(b, a))); if (k < 0) k = 0; out.push(rest.splice(k, 1)[0]); }
  return out;
}
root.PanelDetect = { detect, order, LONG };
if (typeof module !== 'undefined') module.exports = root.PanelDetect;
})(typeof self !== 'undefined' ? self : globalThis);
