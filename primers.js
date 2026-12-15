const COMP = { A: "T", C: "G", G: "C", T: "A", N: "N", a: "t", c: "g", g: "c", t: "a", n: "n" };
export const revcomp = (s) => { let o = ""; for (let i = s.length - 1; i >= 0; i--) o += COMP[s[i]] || "N"; return o; };

function editGlobal(a, b, noLeadDel = false) {
  let prev = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const cur = [noLeadDel ? 1e9 : i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev;
}

function scoreAlign(p, t, end, k) {
  const lo = Math.max(0, end - p.length - k), w = t.slice(lo, end), n = w.length, m = p.length;
  let prev = [];
  for (let j = 0; j <= n; j++) prev.push([0, 0, j]);
  for (let i = 1; i <= m; i++) {
    const cur = [[prev[0][0] - 2, prev[0][1] + 1, prev[0][2]]];
    for (let j = 1; j <= n; j++) {
      const same = p[i - 1] === w[j - 1];
      const c = [[prev[j - 1][0] + (same ? 1 : -1), prev[j - 1][1] + (same ? 0 : 1), prev[j - 1][2]],
        [prev[j][0] - 2, prev[j][1] + 1, prev[j][2]], [cur[j - 1][0] - 2, cur[j - 1][1] + 1, cur[j - 1][2]]];
      let b = c[0];
      for (const x of c) if (x[1] < b[1] || (x[1] === b[1] && x[0] > b[0])) b = x;
      cur.push(b);
    }
    prev = cur;
  }
  const [score, edits, st] = prev[n];
  return { start: lo + st, end, score, errors: edits };
}

function myersEnds(p, t) {
  const m = p.length;
  const peq = { A: 0, C: 0, G: 0, T: 0 };
  for (let i = 0; i < m; i++) if (p[i] in peq) peq[p[i]] |= 1 << i;
  const hb = 1 << (m - 1);
  let pv = m === 32 ? -1 : (1 << m) - 1, mv = 0, score = m;
  const out = new Int32Array(t.length);
  for (let j = 0; j < t.length; j++) {
    const eq = peq[t[j]] || 0;
    const xv = eq | mv;
    const xh = ((((eq & pv) + (pv >>> 0)) ^ pv) | eq);
    let ph = mv | ~(xh | pv);
    let mh = pv & xh;
    if (ph & hb) score++; else if (mh & hb) score--;
    ph <<= 1; mh <<= 1;
    pv = mh | ~(xv | ph);
    mv = ph & xv;
    out[j] = score;
  }
  return out;
}

function dpEnds(p, t) {
  const m = p.length;
  let col = new Int32Array(m + 1);
  for (let i = 0; i <= m; i++) col[i] = i;
  const out = new Int32Array(t.length);
  for (let j = 0; j < t.length; j++) {
    const nc = new Int32Array(m + 1);
    for (let i = 1; i <= m; i++)
      nc[i] = Math.min(col[i] + 1, nc[i - 1] + 1, col[i - 1] + (p[i - 1] === t[j] ? 0 : 1));
    out[j] = nc[m];
    col = nc;
  }
  return out;
}

function findFull(p, t, rate) {
  const k = Math.floor(rate * p.length);
  const ends = p.length <= 32 ? myersEnds(p, t) : dpEnds(p, t);
  let j0 = -1;
  for (let j = 0; j < ends.length; j++) if (ends[j] <= k) { j0 = j; break; }
  if (j0 < 0) return null;
  let best = null;
  for (let j = j0; j < Math.min(ends.length, j0 + p.length + k); j++) {
    if (ends[j] > k) continue;
    const a = scoreAlign(p, t, j + 1, k);
    if (a.errors <= k && (best === null || a.errors < best.errors || (a.errors === best.errors && a.score > best.score))) best = a;
  }
  return best ? { start: best.start, end: best.end, errors: best.errors, len: p.length, score: best.score } : null;
}

function findPartialFront(p, t, rate, minOv) {
  for (let L = p.length - 1; L >= minOv; L--) {
    const s = p.slice(p.length - L), k = Math.floor(rate * L);
    const row = editGlobal(s, t.slice(0, Math.min(t.length, L + k)), true);
    let best = null;
    for (let x = Math.max(minOv, L - k); x < row.length; x++) if (row[x] <= k && (best === null || row[x] < best.d)) best = { x, d: row[x] };
    if (best) return { start: 0, end: best.x, errors: best.d, len: L };
  }
  return null;
}

function findPartialBack(p, t, rate, minOv, from) {
  const n = t.length;
  for (let L = p.length - 1; L >= minOv; L--) {
    const s = p.slice(0, L), k = Math.floor(rate * L);
    const rs = [...s].reverse().join("");
    const tail = t.slice(Math.max(from, n - L - k));
    const rt = [...tail].reverse().join("");
    const row = editGlobal(rs, rt);
    let best = null;
    for (let x = Math.max(1, L - k); x < row.length; x++) if (row[x] <= k && (best === null || row[x] < best.d)) best = { x, d: row[x] };
    if (best) return { start: n - best.x, end: n, errors: best.d, len: L };
  }
  return null;
}

function matchLinked(seq, fwd, back, rate, minOv) {
  const f = findFull(fwd, seq, rate) || findPartialFront(fwd, seq, rate, minOv);
  if (!f) return null;
  const rest = seq.slice(f.end);
  let b = findFull(back, rest, rate);
  if (b) b = { start: b.start + f.end, end: b.end + f.end, errors: b.errors, len: b.len };
  else b = findPartialBack(back, seq, rate, minOv, f.end);
  if (!b || b.start < f.end) return null;
  return { f, b, errors: f.errors + b.errors, len: f.len + b.len };
}

export function makePrimerMatcher(fwdPrimer, revPrimer, rate, trim) {
  const fwd = fwdPrimer.trim().toUpperCase(), rev = revPrimer.trim().toUpperCase();
  const back = revcomp(rev);
  const minOv = Math.max(10, Math.floor(0.8 * Math.min(fwd.length, rev.length)));
  return (seq, qual) => {
    const up = seq.toUpperCase();
    const a = matchLinked(up, fwd, back, rate, minOv);
    const rcSeq = revcomp(seq), rcUp = rcSeq.toUpperCase();
    const b = matchLinked(rcUp, fwd, back, rate, minOv);
    let use = null, s = seq, q = qual, rc = false;
    if (a && (!b || a.errors < b.errors || (a.errors === b.errors && a.len >= b.len))) use = a;
    else if (b) { use = b; s = rcSeq; q = [...qual].reverse().join(""); rc = true; }
    if (!use) return null;
    const from = trim ? use.f.end : use.f.start, to = trim ? use.b.start : use.b.end;
    return { seq: s.slice(from, to), qual: q.slice(from, to), rc };
  };
}
