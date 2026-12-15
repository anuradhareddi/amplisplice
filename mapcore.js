import { revcomp } from "./primers.js";

export const VERSION = "1.0.0";
export const MINUS = "−";
export const MINIMAP2_VERSION = "2.31-r1302";

export const DEFAULTS = {
  ref_mode: "gene", gene_id: "", custom_fasta: "", custom_annotation: "", transcript_id: "",
  gene_label: "", fwd_primer: "", rev_primer: "", primer_error: 0.15, trim_primers: false,
  min_mean_q: 10.0, max_soft_clip: 30, min_intron: 50, splice_tolerance: 3, min_exon_overlap: 10,
  rescue_min_clip: 10, min_reads: 10, min_pct: 0.0, min_samples: 1, max_structures: 59, sample_order: "",
};

export const safeName = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_") || "sample";
export const splitStruct = (name) => name.split(/-(?![^()]*\))/).filter(Boolean);
export const splitRetained = (tok) => tok.split(/\+(?![^()]*\))/);

export function pyFloat(x) {
  if (x === "" || x === null || x === undefined || Number.isNaN(x)) return "";
  if (Number.isInteger(x)) return x.toFixed(1);
  return String(x);
}
export function round2(x) {
  if (!Number.isFinite(x)) return x;
  const y = x * 100;
  let r = Math.round(y);
  if (Math.abs(y - Math.trunc(y)) === 0.5 && r % 2 !== 0) r -= 1;
  return r / 100;
}
export const pyVal = (v) => (typeof v === "boolean" ? (v ? "True" : "False") : v === null || v === undefined ? "" : String(v));
export function tsv(cols, rows) {
  return [cols.join("\t"), ...rows.map((r) => cols.map((c) => r[c]).join("\t"))].join("\n") + "\n";
}

export function parseFasta(text) {
  const seqs = new Map();
  let name = null, buf = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith(">")) {
      if (name !== null) seqs.set(name, buf.join("").toUpperCase());
      name = line.slice(1).trim().split(/\s+/)[0]; buf = [];
    } else if (name !== null) buf.push(line.trim());
  }
  if (name !== null) seqs.set(name, buf.join("").toUpperCase());
  return seqs;
}

const ATTR = /(\S+)\s+"([^"]*)"/g;
export function parseGtf(text, geneId = null, useExonNumber = false) {
  const want = geneId ? geneId.split(".")[0] : null;
  const tx = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const f = line.split("\t");
    if (f.length < 9 || f[2] !== "exon") continue;
    const attrs = {};
    for (const m of f[8].matchAll(ATTR)) (attrs[m[1]] ||= []).push(m[2]);
    const gid = (attrs.gene_id || [""])[0];
    if (want && gid.split(".")[0] !== want) continue;
    const tid = (attrs.transcript_id || ["transcript"])[0];
    if (!tx.has(tid)) tx.set(tid, {
      tid, name: (attrs.transcript_name || [tid])[0], chrom: f[0], strand: "+-".includes(f[6]) && f[6] ? f[6] : "+",
      exons: [], tags: new Set(attrs.tag || []), gene_id: gid, gene_name: (attrs.gene_name || [gid])[0],
    });
    let label = (attrs.exon_label || [""])[0];
    if (!label && useExonNumber) label = (attrs.exon_number || [""])[0];
    tx.get(tid).exons.push([+f[3], +f[4], label]);
  }
  for (const t of tx.values()) t.exons.sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
  return tx;
}

export function parseBed(text) {
  const exons = [];
  let chrom = null, strand = "+";
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^(#|track|browser)/.test(line)) continue;
    const f = line.split("\t");
    chrom = f[0];
    const label = f.length > 3 ? f[3] : "";
    if (f.length > 5 && (f[5] === "+" || f[5] === "-")) strand = f[5];
    exons.push([+f[1] + 1, +f[2], label]);
  }
  exons.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return new Map([["custom", { tid: "custom", name: "custom", chrom, strand, exons, tags: new Set(["custom"]), gene_id: "custom", gene_name: "custom" }]]);
}

export function numberExons(t) {
  const n = t.exons.length;
  t.exons = t.exons.map(([s, e, lab], i) => [s, e, lab || String(t.strand === "-" ? n - i : i + 1)]);
  return t;
}

export function chooseRefTranscript(tx, wanted = "") {
  if (wanted) {
    for (const [tid, t] of tx) if (tid.split(".")[0] === wanted.split(".")[0] || t.name === wanted) return tid;
    throw new Error(`Transcript ${wanted} is not in the annotation.`);
  }
  for (const tag of ["MANE_Select", "Ensembl_canonical"]) for (const [tid, t] of tx) if (t.tags.has(tag)) return tid;
  let best = null;
  for (const [tid, t] of tx) if (!best || t.exons.length > tx.get(best).exons.length || (t.exons.length === tx.get(best).exons.length && tid > best)) best = tid;
  return best;
}

export function fetchSeq(ref, chrom, s0, e0) {
  const r = ref.seqs[chrom];
  if (!r) return "";
  return r.seq.slice(Math.max(0, s0 - r.offset), Math.max(0, e0 - r.offset));
}

export function orderSamples(names, orderText) {
  const wanted = String(orderText || "").split(/[,\n]/).map((x) => x.trim()).filter(Boolean).map(safeName);
  const first = wanted.filter((n) => names.includes(n));
  return [...first, ...[...names].sort().filter((n) => !first.includes(n))];
}

export function parseCigar(c) {
  const ops = [];
  if (c === "*") return ops;
  const re = /(\d+)([MIDNSHP=X])/g;
  let m;
  while ((m = re.exec(c))) ops.push(["MIDNSHP=X".indexOf(m[2]), +m[1]]);
  return ops;
}

export function readBlocks(pos0, ops, minIntron) {
  const blocks = [];
  let pos = pos0, cur = null;
  for (const [op, ln] of ops) {
    if (op === 0 || op === 7 || op === 8) { if (cur === null) cur = pos; pos += ln; }
    else if (op === 2 || op === 3) {
      if (ln >= minIntron) { if (cur !== null) blocks.push([cur + 1, pos]); cur = null; }
      pos += ln;
    }
  }
  if (cur !== null) blocks.push([cur + 1, pos]);
  return blocks.filter((b) => b[1] >= b[0]);
}

export function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0)));
    prev = cur;
  }
  return prev[b.length];
}

export function rescueSoftClips(ops, seq, blocks, allEx, ref, chrom, st) {
  if (!blocks.length || !seq || seq === "*") return blocks;
  const left = ops.length && ops[0][0] === 4 ? ops[0][1] : 0;
  const right = ops.length && ops[ops.length - 1][0] === 4 ? ops[ops.length - 1][1] : 0;
  if (left >= st.rescue_min_clip) {
    const ups = allEx.filter((e) => e[1] < blocks[0][0] - st.min_intron + 1);
    if (ups.length) {
      let best = ups[0];
      for (const e of ups) if (e[1] > best[1]) best = e;
      const [s, e] = best;
      const clip = seq.slice(0, left).toUpperCase();
      const r = fetchSeq(ref, chrom, Math.max(s - 1, e - left), e).toUpperCase();
      if (r.length === left && editDistance(clip, r) <= Math.max(3, Math.floor(0.25 * left))) blocks = [[e - left + 1, e], ...blocks];
    }
  }
  if (right >= st.rescue_min_clip) {
    const downs = allEx.filter((e) => e[0] > blocks[blocks.length - 1][1] + st.min_intron - 1);
    if (downs.length) {
      let best = downs[0];
      for (const e of downs) if (e[0] < best[0]) best = e;
      const [s, e] = best;
      const clip = seq.slice(seq.length - right).toUpperCase();
      const r = fetchSeq(ref, chrom, s - 1, Math.min(e, s - 1 + right)).toUpperCase();
      if (r.length === right && editDistance(clip, r) <= Math.max(3, Math.floor(0.25 * right))) blocks = [...blocks, [s, s + right - 1]];
    }
  }
  return blocks;
}

export function clusterSites(counter, tol, annotated) {
  const mapping = new Map();
  const pos = [...counter.keys()].sort((a, b) => a - b);
  const clusters = [];
  let cur = [];
  for (const p of pos) {
    if (cur.length && p - cur[cur.length - 1] > tol) { clusters.push(cur); cur = []; }
    cur.push(p);
  }
  if (cur.length) clusters.push(cur);
  const ann = [...annotated].sort((a, b) => a - b);
  for (const cl of clusters) {
    let best = cl[0];
    for (const p of cl) {
      const a = [counter.get(p), -Math.abs(p - cl[0])], b = [counter.get(best), -Math.abs(best - cl[0])];
      if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) best = p;
    }
    const near = ann.filter((a) => Math.abs(a - best) <= tol);
    let target = best;
    if (near.length) { target = near[0]; for (const a of near) if (Math.abs(a - best) < Math.abs(target - best)) target = a; }
    for (const p of cl) mapping.set(p, target);
  }
  return mapping;
}

export class ExonLabeller {
  constructor(ref, st) {
    this.ref = ref; this.cfg = st;
    const rt = ref.transcripts.get(ref.ref_tid);
    this.refExons = rt.exons.map((x) => [...x]);
    this.minus = ref.strand === "-";
    const order = [...this.refExons].sort((a, b) => (this.minus ? b[0] - a[0] : a[0] - b[0]));
    this.rank = new Map(order.map((x, i) => [x[2], i]));
    this.novel = new Map();
    this.rows = new Map();
    const seqOf = new Map(this.refExons.map(([s, e, lab]) => [lab, fetchSeq(ref, ref.chrom, s - 1, e).toUpperCase()]));
    this.sameAs = new Map();
    const byRank = [...seqOf.keys()].sort((a, b) => this.rank.get(a) - this.rank.get(b));
    for (const lab of byRank) {
      for (const other of byRank) {
        if (this.rank.get(other) >= this.rank.get(lab)) break;
        if (seqOf.get(other) === seqOf.get(lab) && !this.sameAs.has(other)) { this.sameAs.set(lab, other); break; }
      }
    }
  }
  collapseCopies(labels) {
    const out = [...labels];
    out.forEach((t, i) => {
      const canon = this.sameAs.get(t);
      if (canon && !out.includes(canon)) {
        const copies = out.filter((x) => this.sameAs.get(x) === canon);
        if (copies.length === 1) out[i] = canon;
      }
    });
    return out;
  }
  precedingLabel(s, e) {
    if (this.minus) {
      const prev = this.refExons.filter((x) => x[0] > e);
      if (!prev.length) return "0";
      let b = prev[0]; for (const x of prev) if (x[0] < b[0]) b = x; return b[2];
    }
    const prev = this.refExons.filter((x) => x[1] < s);
    if (!prev.length) return "0";
    let b = prev[0]; for (const x of prev) if (x[1] > b[1]) b = x; return b[2];
  }
  labelBlock(s, e, first, last) {
    const tol = this.cfg.splice_tolerance, ov = this.cfg.min_exon_overlap;
    const hits = this.refExons.filter((x) => Math.min(e, x[1]) - Math.max(s, x[0]) + 1 >= ov);
    const leftInt = !first, rightInt = !last;
    if (hits.length === 1) {
      const [rs, re, lab] = hits[0];
      const dl = leftInt ? s - rs : 0, dr = rightInt ? e - re : 0;
      if (Math.abs(dl) <= tol && Math.abs(dr) <= tol) return [lab, "reference", rs, re];
      const delta = -dl + dr;
      const name = delta === 0 ? `${lab}(shift${dl > 0 ? "+" : MINUS}${Math.abs(dl)})` : `${lab}(${delta > 0 ? "+" : MINUS}${Math.abs(delta)})`;
      return [name, "length_variant", leftInt ? s : rs, rightInt ? e : re];
    }
    if (hits.length > 1) {
      const labs = [...hits].sort((a, b) => (this.minus ? b[0] - a[0] : a[0] - b[0]));
      return [labs.map((x) => x[2]).join("+"), "retained_intron", leftInt ? s : Math.min(...hits.map((x) => x[0])), rightInt ? e : Math.max(...hits.map((x) => x[1]))];
    }
    const key = `${leftInt ? s : "None"}|${rightInt ? e : "None"}`;
    if (!this.novel.has(key)) {
      const base = this.precedingLabel(s, e);
      const used = new Set([...this.novel.values(), ...this.refExons.map((x) => x[2])]);
      let name = base + "x";
      for (const letter of "abcdefghijklmnopqrstuvwxyz") if (!used.has(base + letter)) { name = base + letter; break; }
      this.novel.set(key, name);
    }
    return [this.novel.get(key), "novel", s, e];
  }
  labelBlocks(blocks) {
    const n = blocks.length;
    let out = [];
    blocks.forEach(([s, e], i) => {
      const [lab, kind, rs, re] = this.labelBlock(s, e, i === 0, i === n - 1);
      if (!this.rows.has(lab)) this.rows.set(lab, { variant: lab, kind, chrom: this.ref.chrom, start_1based: rs, end: re, strand: this.ref.strand });
      out.push(lab);
    });
    if (this.minus) out = out.reverse();
    return this.collapseCopies(out);
  }
}

const median = (arr) => {
  const a = [...arr].sort((x, y) => x - y), n = a.length;
  return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
};

export function chainBlocks(key, starts, ends) {
  const pts = [Math.trunc(median(starts))];
  for (const [a, b] of key) pts.push(a, b);
  pts.push(Math.trunc(median(ends)));
  const out = [];
  for (let i = 0; i < pts.length; i += 2) out.push([pts[i], pts[i + 1]]);
  return out;
}

export function buildChains(readsBySample, ref, st) {
  const allEx = allExons(ref);
  const leftCt = new Map(), rightCt = new Map();
  const inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  for (const lst of readsBySample.values()) for (const r of lst) if (r) for (let i = 0; i < r.j.length; i += 2) { inc(leftCt, r.j[i]); inc(rightCt, r.j[i + 1]); }
  const lmap = clusterSites(leftCt, st.splice_tolerance, new Set(allEx.map((x) => x[1])));
  const rmap = clusterSites(rightCt, st.splice_tolerance, new Set(allEx.map((x) => x[0])));
  const chains = new Map();
  const readChain = new Map();
  for (const [sample, lst] of readsBySample) {
    const assigned = new Array(lst.length).fill(null);
    lst.forEach((r, idx) => {
      if (!r) return;
      const key = [];
      for (let i = 0; i < r.j.length; i += 2) key.push([lmap.get(r.j[i]), rmap.get(r.j[i + 1])]);
      let ok = true;
      for (let i = 0; i + 1 < key.length; i++) if (!(key[i][1] <= key[i + 1][0])) ok = false;
      if (key.length && !(r.s <= key[0][0] && key[key.length - 1][1] <= r.e)) ok = false;
      if (!ok) return;
      const k = key.map((x) => x.join("-")).join(";");
      if (!chains.has(k)) chains.set(k, { key, counts: new Map(), starts: [], ends: [] });
      const c = chains.get(k);
      c.counts.set(sample, (c.counts.get(sample) || 0) + 1);
      c.starts.push(r.s); c.ends.push(r.e);
      assigned[idx] = k;
    });
    readChain.set(sample, assigned);
  }
  return { chains, readChain };
}

export function allExons(ref) {
  const seen = new Set(), out = [];
  for (const t of ref.transcripts.values()) for (const [s, e] of t.exons) { const k = `${s},${e}`; if (!seen.has(k)) { seen.add(k); out.push([s, e]); } }
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

function findHits(seq, primer, maxMm = 2) {
  const n = primer.length, hits = [];
  for (let i = 0; i + n <= seq.length; i++) {
    let mm = 0;
    for (let k = 0; k < n; k++) if (seq[i + k] !== primer[k] && ++mm > maxMm) break;
    if (mm <= maxMm) hits.push(i);
  }
  return hits;
}

export function insilicoPcr(ref, st, labeller) {
  const fwd = st.fwd_primer.trim().toUpperCase(), rev = st.rev_primer.trim().toUpperCase();
  const products = [];
  for (const [tid, t] of ref.transcripts) {
    const ex = t.exons.map(([s, e]) => [s, e]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let mseq = ex.map(([s, e]) => fetchSeq(ref, t.chrom, s - 1, e).toUpperCase()).join("");
    let gpos = [];
    for (const [s, e] of ex) for (let p = s; p <= e; p++) gpos.push(p);
    if (t.strand === "-") { mseq = revcomp(mseq); gpos = gpos.reverse(); }
    let best = null;
    for (const [p1, p2] of [[fwd, rev], [rev, fwd]]) {
      const h1 = findHits(mseq, p1), h2 = findHits(mseq, revcomp(p2));
      for (const a of h1) for (const b of h2) {
        const end = b + p2.length;
        if (end > a && (best === null || end - a < best[1] - best[0])) best = [a, end];
      }
    }
    if (!best) continue;
    const [a, b] = best;
    const span = gpos.slice(a, b).sort((x, y) => x - y);
    const blocks = [];
    let cs = span[0], prev = span[0];
    for (const p of span.slice(1)) { if (p !== prev + 1) { blocks.push([cs, prev]); cs = p; } prev = p; }
    blocks.push([cs, prev]);
    const labels = labeller.labelBlocks(blocks);
    products.push({ transcript_id: tid, transcript_name: t.name, structure: labels.join("-"), size_bp: b - a, sequence: mseq.slice(a, b) });
  }
  return products;
}

export function analyse({ names, phase1, ref, st }) {
  const readsBySample = new Map(names.map((s) => [s, phase1.get(s).reads]));
  const { chains, readChain } = buildChains(readsBySample, ref, st);
  const labeller = new ExonLabeller(ref, st);
  const structCounts = new Map(), structBlocks = new Map(), chainRows = [], chainName = new Map();
  const total = (c) => [...c.counts.values()].reduce((a, b) => a + b, 0);
  const sorted = [...chains.entries()].sort((a, b) => total(b[1]) - total(a[1]));
  for (const [k, c] of sorted) {
    const bl = chainBlocks(c.key, c.starts, c.ends);
    const sname = labeller.labelBlocks(bl).join("-");
    chainName.set(k, sname);
    if (!structCounts.has(sname)) structCounts.set(sname, new Map());
    const sc = structCounts.get(sname);
    for (const [s, n] of c.counts) sc.set(s, (sc.get(s) || 0) + n);
    if (!structBlocks.has(sname)) structBlocks.set(sname, bl);
    const row = { structure: sname, junctions: c.key.map(([a, b]) => `${a}-${b}`).join(";") || "none", total_reads: total(c) };
    for (const s of names) row[s] = c.counts.get(s) || 0;
    chainRows.push(row);
  }
  const perRead = new Map();
  for (const s of names) perRead.set(s, readChain.get(s).map((k) => (k === null ? "unassigned" : chainName.get(k))));
  if (!structCounts.size) throw new Error("No reads passed all filters. Check primers and reference.");

  const sizes = new Map([...structBlocks].map(([sn, bl]) => [sn, bl.reduce((a, [s, e]) => a + e - s + 1, 0)]));
  const fullRows = [...structCounts].map(([sn, cnt]) => {
    const r = { structure: sn, total_reads: names.reduce((a, s) => a + (cnt.get(s) || 0), 0), product_size_bp: sizes.get(sn) };
    for (const s of names) r[s] = cnt.get(s) || 0;
    return r;
  });
  fullRows.sort((a, b) => b.total_reads - a.total_reads);
  const files = {};
  const gene = st.__gene;
  files[`02_isoform_usage/${gene}_structure_reads.tsv`] = tsv(["structure", "total_reads", "product_size_bp", ...names], fullRows);
  files[`02_isoform_usage/${gene}_read_chains.tsv`] = tsv(["structure", "junctions", "total_reads", ...names], chainRows);

  const rows = labeller.rows;
  const exReads = new Map();
  for (const [sn, cnt] of structCounts) {
    const tot = [...cnt.values()].reduce((a, b) => a + b, 0);
    for (const t of new Set(splitStruct(sn))) exReads.set(t, (exReads.get(t) || 0) + tot);
  }
  const rt = ref.transcripts.get(ref.ref_tid);
  const refCoord = new Map(rt.exons.map(([s, e, lab]) => [lab, [s, e]]));
  for (const [s, e, lab] of rt.exons) if (!rows.has(lab)) rows.set(lab, { variant: lab, kind: "reference", chrom: ref.chrom, start_1based: s, end: e, strand: ref.strand });
  const orderKey = new Map([...rt.exons].sort((a, b) => (ref.strand === "-" ? b[0] - a[0] : a[0] - b[0])).map((x, i) => [x[2], i]));
  const sortKey = (lab) => {
    if (orderKey.has(lab)) return [orderKey.get(lab), lab];
    const base = lab.split(/[(+]/)[0];
    return [(orderKey.has(base) ? orderKey.get(base) : 999) + 0.5, lab];
  };
  const cmpKey = (a, b) => { const x = sortKey(a), y = sortKey(b); return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0); };
  const exRows = [...rows.keys()].sort(cmpKey).map((lab) => {
    const r = rows.get(lab), rs = refCoord.get(lab);
    return { ...r, length: r.end - r.start_1based + 1, reads_total: exReads.get(lab) || 0,
      same_splice_sites_as_reference: pyVal(Boolean(rs && rs[0] === r.start_1based && rs[1] === r.end)),
      same_sequence_as: labeller.sameAs.get(lab) || "" };
  });
  files[`02_isoform_usage/${gene}_exon_variants.tsv`] = tsv(["variant", "kind", "chrom", "start_1based", "end", "strand", "length", "reads_total", "same_splice_sites_as_reference", "same_sequence_as"], exRows);

  const prods = insilicoPcr(ref, st, labeller);
  files[`02_isoform_usage/${gene}_expected_products.fa`] = prods.map((p) => `>${p.transcript_name}|${p.structure}|${p.size_bp}bp\n${p.sequence}\n`).join("");
  files[`02_isoform_usage/${gene}_structures.fa`] = fullRows.map((r) => {
    let seq = structBlocks.get(r.structure).map(([s, e]) => fetchSeq(ref, ref.chrom, s - 1, e).toUpperCase()).join("");
    if (ref.strand === "-") seq = revcomp(seq);
    return `>${r.structure}|${seq.length}bp|${r.total_reads}reads\n${seq}\n`;
  }).join("");
  return { files, perRead };
}

export function parseTsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.length);
  const cols = lines[0].split("\t");
  return { cols, rows: lines.slice(1).map((l) => { const f = l.split("\t"); return Object.fromEntries(cols.map((c, i) => [c, f[i] ?? ""])); }) };
}

export function report(files, log = () => {}) {
  const info = JSON.parse(files["run_info.json"]);
  const st = info.settings, gene = info.gene, names = info.samples;
  const dir = "02_isoform_usage/";
  const full = parseTsv(files[`${dir}${gene}_structure_reads.tsv`]);
  const idx = full.rows.map((r) => String(r.structure));
  if (!idx.length) throw new Error("No reads passed all filters. Check primers and reference.");
  const reads = new Map(full.rows.map((r) => [String(r.structure), names.map((s) => parseInt(r[s] || "0", 10))]));
  const sizes = new Map(full.rows.map((r) => [String(r.structure), parseInt(r.product_size_bp, 10)]));
  const totals = names.map((_, i) => idx.reduce((a, s) => a + reads.get(s)[i], 0));
  const pctOf = (v, i) => (totals[i] ? (v / totals[i]) * 100 : NaN);
  const keep0 = idx.filter((s) => reads.get(s).filter((v, i) => v >= st.min_reads && (Number.isNaN(pctOf(v, i)) ? 0 : pctOf(v, i)) >= st.min_pct).length >= st.min_samples);
  const sum = (s) => reads.get(s).reduce((a, b) => a + b, 0);
  const keep = keep0.map((s, i) => [s, i]).sort((a, b) => sum(b[0]) - sum(a[0]) || a[1] - b[1]).map((x) => x[0]).slice(0, st.max_structures);
  const other = idx.filter((s) => !keep.includes(s));
  const shown = new Map(keep.map((s) => [s, reads.get(s)]));
  if (other.length) shown.set("Other", names.map((_, i) => other.reduce((a, s) => a + reads.get(s)[i], 0)));
  const shownPct = new Map([...shown].map(([s, v]) => [s, v.map((x, i) => (totals[i] ? (x / totals[i]) * 100 : 0))]));
  log(`Thresholds: >= ${st.min_reads} reads and >= ${pyFloat(st.min_pct)}% in >= ${st.min_samples} sample(s): ${keep.length} structures shown, ${other.length} grouped as Other`);

  const summCols = ["structure", "n_exons", "product_size_bp", "total_reads", ...names.flatMap((s) => [`${s}_reads`, `${s}_pct`])];
  const summ = [...shown].map(([s, v]) => {
    const r = { structure: s, n_exons: s === "Other" ? 0 : splitStruct(s).length, product_size_bp: s === "Other" ? "" : sizes.get(s), total_reads: v.reduce((a, b) => a + b, 0) };
    names.forEach((n, i) => { r[`${n}_reads`] = v[i]; r[`${n}_pct`] = pyFloat(round2(shownPct.get(s)[i])); });
    return r;
  });
  files[`${dir}${gene}_structure_summary.tsv`] = tsv(summCols, summ);

  const ex = parseTsv(files[`${dir}${gene}_exon_variants.tsv`]);
  const exOrder = new Map(ex.rows.map((r, i) => [r.variant, i]));
  const okey = (x) => [exOrder.has(x) ? exOrder.get(x) : 1e6, x];
  const cmp = (a, b) => (a[0] - b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
  const denom = names.map((_, i) => keep.reduce((a, s) => a + reads.get(s)[i], 0));
  const baseOf = (t) => t.split("(")[0];
  const incReads = new Map(), verReads = new Map();
  const add = (m, k, v) => { if (!m.has(k)) m.set(k, names.map(() => 0)); const a = m.get(k); v.forEach((x, i) => { a[i] += x; }); };
  for (const s of keep) {
    const toks = splitStruct(s);
    for (const b of new Set(toks.map(baseOf))) add(incReads, b, reads.get(s));
    for (const t of new Set(toks)) add(verReads, t, reads.get(s));
  }
  const incKeys = [...incReads.keys()].sort((a, b) => cmp(okey(a), okey(b)));
  files[`${dir}${gene}_exon_inclusion_reads.tsv`] = tsv(["exon", ...names], incKeys.map((b) => ({ exon: b, ...Object.fromEntries(names.map((s, i) => [s, incReads.get(b)[i]])) })));
  files[`${dir}${gene}_exon_inclusion_percent.tsv`] = tsv(["exon", ...names], incKeys.map((b) => ({ exon: b, ...Object.fromEntries(names.map((s, i) => [s, denom[i] ? pyFloat(round2((incReads.get(b)[i] / denom[i]) * 100)) : ""])) })));
  const verKeys = [...verReads.keys()].sort((a, b) => cmp(okey(baseOf(a)), okey(baseOf(b))) || cmp(okey(a), okey(b)));
  const vrows = [];
  for (const t of verKeys) {
    const b = baseOf(t);
    names.forEach((s, i) => {
      const tot = incReads.has(b) ? incReads.get(b)[i] : 0, c = verReads.get(t)[i];
      vrows.push({ exon: b, version: t, sample: s, reads: c, pct_of_reads_with_exon: pyFloat(tot ? round2((100 * c) / tot) : 0) });
    });
  }
  files[`${dir}${gene}_exon_version_percent.tsv`] = tsv(["exon", "version", "sample", "reads", "pct_of_reads_with_exon"], vrows);

  const expBy = new Map();
  const fa = files[`${dir}${gene}_expected_products.fa`];
  if (fa !== undefined) for (const line of fa.split("\n")) if (line.startsWith(">")) {
    const parts = line.slice(1).split("|"), size = parts.pop(), sname = parts.pop(), tname = parts.join("|");
    if (!expBy.has(sname)) expBy.set(sname, []);
    expBy.get(sname).push([tname, parseInt(size.replace("bp", ""), 10)]);
  }
  const eo = [];
  for (const [sname, plist] of expBy) {
    const obs = reads.get(sname);
    const tot = obs ? obs.reduce((a, b) => a + b, 0) : 0;
    eo.push({ structure: sname, status: obs && tot > 0 ? "annotated, detected" : "annotated, NOT detected",
      transcripts: [...new Set(plist.map((x) => x[0]))].sort().join(","), expected_size_bp: plist[0][1], total_reads: tot,
      ...Object.fromEntries(names.map((s, i) => [s, obs ? obs[i] : 0])) });
  }
  for (const s of keep) if (!expBy.has(s)) eo.push({ structure: s, status: "NOT annotated (novel/cryptic)", transcripts: "", expected_size_bp: "", total_reads: sum(s), ...Object.fromEntries(names.map((n, i) => [n, reads.get(s)[i]])) });
  files[`${dir}${gene}_expected_vs_observed.tsv`] = tsv(["structure", "status", "transcripts", "expected_size_bp", "total_reads", ...names], eo);

  const note = `Exon structures are shown if they have at least ${st.min_reads} reads and at least ${pyFloat(st.min_pct)}% of the sample's reads in at least ${st.min_samples} sample(s); the rest are grouped as other. Reference: ${info.reference}.`;
  files[`${dir}${gene}_settings.txt`] = Object.entries(st).map(([k, v]) => `${k}\t${typeof v === "boolean" ? (v ? "True" : "False") : typeof v === "number" && ["primer_error", "min_mean_q", "min_pct"].includes(k) ? pyFloat(v) : v}\n`).join("");
  return {
    plot: { samples: names, structures: [...shown.keys()], pct: shownPct, reads: shown, exRows: ex.rows, sizes, annotated: new Set(expBy.keys()), note },
    summary: summ, gene,
  };
}
