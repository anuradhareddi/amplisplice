export const VERSION = "1.0.0";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function streamBytes(u8, transform) {
  const stream = new Blob([u8]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export const inflateRaw = (u8) => streamBytes(u8, new DecompressionStream("deflate-raw"));
export const deflateRaw = (u8) => streamBytes(u8, new CompressionStream("deflate-raw"));

export async function readZip(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a ZIP file");
  const n = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const entries = [];
  for (let k = 0; k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("Bad ZIP directory");
    const method = dv.getUint16(p + 10, true);
    let csize = dv.getUint32(p + 20, true);
    let usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    let loff = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    let e = p + 46 + nlen;
    const eEnd = e + elen;
    while (e + 4 <= eEnd) {
      const id = dv.getUint16(e, true), sz = dv.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        const rd = () => { const v = Number(dv.getBigUint64(q, true)); q += 8; return v; };
        if (usize === 0xffffffff) usize = rd();
        if (csize === 0xffffffff) csize = rd();
        if (loff === 0xffffffff) loff = rd();
      }
      e += 4 + sz;
    }
    entries.push({ name, method, csize, usize, loff });
    p += 46 + nlen + elen + clen;
  }
  return entries.filter((en) => !en.name.endsWith("/")).map((en) => ({
    name: en.name,
    size: en.usize,
    async data() {
      const ln = dv.getUint16(en.loff + 26, true), le = dv.getUint16(en.loff + 28, true);
      const start = en.loff + 30 + ln + le;
      const raw = u8.subarray(start, start + en.csize);
      if (en.method === 0) return raw;
      if (en.method === 8) return inflateRaw(raw);
      throw new Error(`ZIP method ${en.method} not supported (${en.name})`);
    },
  }));
}

export function writeZip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true); lh.setUint32(14, crc, true); lh.setUint32(18, size, true);
    lh.setUint32(22, size, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + size;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}

export async function bgzfDecompress(u8, onProgress) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const blocks = [];
  let p = 0;
  while (p + 18 <= u8.length) {
    if (u8[p] !== 31 || u8[p + 1] !== 139) throw new Error("Not a BGZF/BAM file");
    const xlen = dv.getUint16(p + 10, true);
    let bsize = -1, q = p + 12;
    while (q < p + 12 + xlen) {
      const si1 = u8[q], si2 = u8[q + 1], slen = dv.getUint16(q + 2, true);
      if (si1 === 66 && si2 === 67) bsize = dv.getUint16(q + 4, true);
      q += 4 + slen;
    }
    if (bsize < 0) throw new Error("BGZF block without BSIZE");
    const total = bsize + 1;
    const isize = dv.getUint32(p + total - 4, true);
    if (isize > 0) blocks.push([p + 12 + xlen, p + total - 8, isize]);
    p += total;
  }
  const outLen = blocks.reduce((a, b) => a + b[2], 0);
  const out = new Uint8Array(outLen);
  let o = 0;
  const BATCH = 128;
  for (let i = 0; i < blocks.length; i += BATCH) {
    const part = blocks.slice(i, i + BATCH);
    const res = await Promise.all(part.map(([a, b]) => inflateRaw(u8.subarray(a, b))));
    for (const r of res) { out.set(r, o); o += r.length; }
    if (onProgress) onProgress(Math.min(1, (i + BATCH) / blocks.length));
  }
  return out;
}

const BGZF_EOF = new Uint8Array([31, 139, 8, 4, 0, 0, 0, 0, 0, 255, 6, 0, 66, 67, 2, 0, 27, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const BLOCK = 65280;

async function bgzfCompress(u8) {
  const chunks = [];
  for (let i = 0; i < u8.length; i += BLOCK) chunks.push(u8.subarray(i, Math.min(u8.length, i + BLOCK)));
  const out = [], coff = [];
  let c = 0;
  const BATCH = 64;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const part = chunks.slice(i, i + BATCH);
    const comp = await Promise.all(part.map((ch) => deflateRaw(ch)));
    comp.forEach((cd, k) => {
      const ch = part[k];
      const blk = new Uint8Array(18 + cd.length + 8);
      blk.set([31, 139, 8, 4, 0, 0, 0, 0, 0, 255, 6, 0, 66, 67, 2, 0], 0);
      const dv = new DataView(blk.buffer);
      dv.setUint16(16, blk.length - 1, true);
      blk.set(cd, 18);
      dv.setUint32(18 + cd.length, crc32(ch), true);
      dv.setUint32(22 + cd.length, ch.length, true);
      coff.push(c); c += blk.length; out.push(blk);
    });
  }
  return { parts: out, coff, end: c };
}

const CIGAR_OPS = "MIDNSHP=X";
const SEQ_CODES = "=ACMGRSVTWYHKDBN";

export function parseBam(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, true) !== 0x014d4142) throw new Error("Not a BAM file (bad magic)");
  const lText = dv.getInt32(4, true);
  let p = 8 + lText;
  const nRef = dv.getInt32(p, true); p += 4;
  const refs = [];
  const dec = new TextDecoder();
  for (let i = 0; i < nRef; i++) {
    const ln = dv.getInt32(p, true);
    const name = dec.decode(u8.subarray(p + 4, p + 4 + ln - 1));
    const len = dv.getInt32(p + 4 + ln, true);
    refs.push({ name, len });
    p += 8 + ln;
  }
  return { header: u8.subarray(0, p), refs, firstRecord: p, u8, dv };
}

export function* records(bam) {
  const { u8, dv } = bam;
  let p = bam.firstRecord;
  const dec = new TextDecoder();
  while (p + 4 <= u8.length) {
    const bs = dv.getInt32(p, true);
    const end = p + 4 + bs;
    const lName = u8[p + 12], nCig = dv.getUint16(p + 16, true), lSeq = dv.getInt32(p + 20, true);
    const rec = {
      start: p, end, refID: dv.getInt32(p + 4, true), pos: dv.getInt32(p + 8, true),
      flag: dv.getUint16(p + 18, true), lSeq,
      _nameAt: p + 36, _lName: lName, _cigAt: p + 36 + lName, _nCig: nCig,
      _seqAt: p + 36 + lName + 4 * nCig,
    };
    rec._qualAt = rec._seqAt + ((lSeq + 1) >> 1);
    rec._auxAt = rec._qualAt + lSeq;
    rec.name = () => dec.decode(u8.subarray(rec._nameAt, rec._nameAt + lName - 1));
    rec.cigar = () => {
      const c = [];
      for (let i = 0; i < nCig; i++) {
        const v = dv.getUint32(rec._cigAt + 4 * i, true);
        c.push([CIGAR_OPS[v & 15], v >>> 4]);
      }
      return c;
    };
    rec.base = (i) => SEQ_CODES[(u8[rec._seqAt + (i >> 1)] >> (i & 1 ? 0 : 4)) & 15];
    rec.qual = (i) => u8[rec._qualAt + i];
    rec.raw = () => u8.subarray(rec.start, rec.end);
    rec.tag = (want) => getTag(u8, dv, rec._auxAt, end, want);
    yield rec;
    p = end;
  }
}

function getTag(u8, dv, p, end, want) {
  const dec = new TextDecoder();
  const size = { A: 1, c: 1, C: 1, s: 2, S: 2, i: 4, I: 4, f: 4 };
  while (p + 3 <= end) {
    const tag = String.fromCharCode(u8[p], u8[p + 1]), t = String.fromCharCode(u8[p + 2]);
    p += 3;
    if (t === "Z" || t === "H") {
      let q = p; while (u8[q] !== 0) q++;
      if (tag === want) return dec.decode(u8.subarray(p, q));
      p = q + 1;
    } else if (t === "B") {
      const sub = String.fromCharCode(u8[p]); const n = dv.getInt32(p + 1, true);
      p += 5 + n * size[sub];
    } else {
      if (tag === want) {
        if (t === "A") return String.fromCharCode(u8[p]);
        if (t === "c") return dv.getInt8(p); if (t === "C") return u8[p];
        if (t === "s") return dv.getInt16(p, true); if (t === "S") return dv.getUint16(p, true);
        if (t === "i") return dv.getInt32(p, true); if (t === "I") return dv.getUint32(p, true);
        if (t === "f") return dv.getFloat32(p, true);
      }
      p += size[t];
    }
  }
  return undefined;
}

export function isPrimaryMapped(rec) {
  return rec.refID >= 0 && !(rec.flag & (4 | 256 | 2048)) && rec._nCig > 0;
}

export function refEnd(rec) {
  let e = rec.pos;
  for (const [op, ln] of rec.cigar()) if ("MDN=X".includes(op)) e += ln;
  return e;
}

function reg2bin(beg, end) {
  end -= 1;
  if (beg >> 14 === end >> 14) return ((1 << 15) - 1) / 7 + (beg >> 14);
  if (beg >> 17 === end >> 17) return ((1 << 12) - 1) / 7 + (beg >> 17);
  if (beg >> 20 === end >> 20) return ((1 << 9) - 1) / 7 + (beg >> 20);
  if (beg >> 23 === end >> 23) return ((1 << 6) - 1) / 7 + (beg >> 23);
  if (beg >> 26 === end >> 26) return ((1 << 3) - 1) / 7 + (beg >> 26);
  return 0;
}

export async function writeBam(bam, recs) {
  const total = bam.header.length + recs.reduce((a, r) => a + (r.end - r.start), 0);
  const u = new Uint8Array(total);
  u.set(bam.header, 0);
  let o = bam.header.length;
  const meta = [];
  for (const r of recs) {
    const raw = r.raw();
    u.set(raw, o);
    meta.push({ uoff: o, uend: o + raw.length, refID: r.refID, pos: r.pos, end: Math.max(refEnd(r), r.pos + 1), mapped: !(r.flag & 4) });
    o += raw.length;
  }
  const { parts, coff, end } = await bgzfCompress(u);
  const voff = (uo) => {
    const b = Math.floor(uo / BLOCK), w = uo % BLOCK;
    if (b >= coff.length) return end * 65536;
    return coff[b] * 65536 + w;
  };
  const refIdx = bam.refs.map(() => ({ bins: new Map(), lin: [], beg: null, endv: null, nm: 0, nu: 0 }));
  for (const m of meta) {
    if (m.refID < 0) continue;
    const R = refIdx[m.refID];
    const vb = voff(m.uoff), ve = voff(m.uend);
    const bin = reg2bin(m.pos, m.end);
    if (!R.bins.has(bin)) R.bins.set(bin, []);
    const ch = R.bins.get(bin);
    if (ch.length && ch[ch.length - 1][1] === vb) ch[ch.length - 1][1] = ve; else ch.push([vb, ve]);
    for (let w = m.pos >> 14; w <= (m.end - 1) >> 14; w++) {
      if (R.lin[w] === undefined || vb < R.lin[w]) R.lin[w] = vb;
    }
    if (R.beg === null) R.beg = vb;
    R.endv = ve;
    if (m.mapped) R.nm++; else R.nu++;
  }
  const bytes = [];
  const u32 = (v) => { const b = new DataView(new ArrayBuffer(4)); b.setUint32(0, v, true); bytes.push(new Uint8Array(b.buffer)); };
  const u64 = (v) => { const b = new DataView(new ArrayBuffer(8)); b.setUint32(0, v % 4294967296, true); b.setUint32(4, Math.floor(v / 4294967296), true); bytes.push(new Uint8Array(b.buffer)); };
  bytes.push(new Uint8Array([66, 65, 73, 1]));
  u32(bam.refs.length);
  for (const R of refIdx) {
    const nBins = R.bins.size + (R.beg !== null ? 1 : 0);
    u32(nBins);
    for (const [bin, chunks] of [...R.bins.entries()].sort((a, b) => a[0] - b[0])) {
      u32(bin); u32(chunks.length);
      for (const [a, b] of chunks) { u64(a); u64(b); }
    }
    if (R.beg !== null) { u32(37450); u32(2); u64(R.beg); u64(R.endv); u64(R.nm); u64(R.nu); }
    let last = 0;
    const lin = [];
    for (let i = 0; i < R.lin.length; i++) { if (R.lin[i] !== undefined) last = R.lin[i]; lin.push(R.lin[i] === undefined ? last : R.lin[i]); }
    u32(lin.length);
    for (const v of lin) u64(v);
  }
  u64(0);
  return {
    bam: new Blob([...parts, BGZF_EOF], { type: "application/octet-stream" }),
    bai: new Blob(bytes, { type: "application/octet-stream" }),
  };
}

export function parseExonTable(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const head = lines[0].split("\t");
  const col = (n) => head.indexOf(n);
  const need = ["variant", "kind", "chrom", "start_1based", "end"];
  for (const n of need) if (col(n) < 0) throw new Error(`Exon table has no '${n}' column`);
  const rows = lines.slice(1).map((l) => {
    const f = l.split("\t");
    return {
      label: f[col("variant")].trim(), kind: f[col("kind")],
      chrom: f[col("chrom")], start: +f[col("start_1based")], end: +f[col("end")],
      strand: col("strand") >= 0 ? f[col("strand")] : "",
      sameAs: col("same_sequence_as") >= 0 ? (f[col("same_sequence_as")] || "").trim() : "",
    };
  });
  const refRows = rows.filter((r) => r.kind.startsWith("reference"));
  let strand = (rows.find((r) => r.strand === "+" || r.strand === "-") || {}).strand;
  if (!strand) strand = refRows.length > 1 && refRows[0].start > refRows[refRows.length - 1].start ? "-" : "+";
  const order = [...refRows].sort((a, b) => (strand === "-" ? b.start - a.start : a.start - b.start)).map((r) => r.label);
  const len = Object.fromEntries(rows.map((r) => [r.label, r.end - r.start + 1]));
  return { rows, refRows, strand, order, len, chrom: rows[0] ? rows[0].chrom : "" };
}

export const splitStruct = (s) => s.split(/-(?![^()]*\))/).map((t) => t.trim()).filter(Boolean);
const normTok = (t) => t.replace(/\(-/, "(\u2212").replace(/\(shift-/, "(shift\u2212");

export const baseLabel = (t) => t.replace(/\*$/, "").split("(")[0];

export function labelRead(rec, layout, opt = {}) {
  const minIntron = opt.minIntron ?? 50, tol = opt.tol ?? 3, outer = opt.outer ?? 25, minOv = opt.minOv ?? 10;
  const blocks = [];
  let pos = rec.pos, cur = null;
  for (const [op, ln] of rec.cigar()) {
    if ("M=X".includes(op)) { if (cur === null) cur = pos; pos += ln; }
    else if (op === "D" || op === "N") {
      if (ln >= minIntron) { if (cur !== null) blocks.push([cur + 1, pos]); cur = null; }
      pos += ln;
    }
  }
  if (cur !== null) blocks.push([cur + 1, pos]);
  const toks = blocks.map(([s, e], i) => {
    const first = i === 0, last = i === blocks.length - 1;
    let best = null;
    for (const r of layout.rows) {
      if (Math.min(e, r.end) - Math.max(s, r.start) + 1 < minOv) continue;
      const dl = Math.abs(s - r.start), dr = Math.abs(e - r.end);
      const inner = (first ? 0 : dl) + (last ? 0 : dr);
      const score = inner + 0.01 * Math.abs((e - s) - (r.end - r.start));
      if (!best || score < best.score) best = { r, score, dl, dr };
    }
    if (!best) return `?${s}-${e}`;
    if ((!first && best.dl > tol) || (!last && best.dr > tol)) return `?${s}-${e}`;
    const shifted = (first && best.dl > outer && s < best.r.start) || (last && best.dr > outer && e > best.r.end);
    return best.r.label + (shifted ? "*" : "");
  });
  let out = layout.strand === "-" ? toks.reverse() : toks;
  const sameAs = Object.fromEntries(layout.rows.filter((r) => r.sameAs).map((r) => [r.label, r.sameAs]));
  out = out.map((t) => {
    const c = sameAs[t];
    if (!c || out.includes(c)) return t;
    return out.filter((x) => sameAs[x] === c).length === 1 ? c : t;
  });
  return out;
}

export function readTokens(rec, layout) {
  const xe = rec.tag("XE");
  if (typeof xe === "string") return xe === "unassigned" ? ["unassigned"] : splitStruct(xe);
  return labelRead(rec, layout);
}

export function parseIsoforms(text, layout) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    let name = null, chain = line;
    const m = line.match(/^([^:]+):\s*(.+)$/);
    if (m) { name = m[1].trim(); chain = m[2].trim(); }
    const toks = [];
    for (const t of splitStruct(chain).map(normTok)) {
      const r = t.match(/^(.+)\.\.(.+)$/);
      if (r) {
        const a = layout.order.indexOf(r[1]), b = layout.order.indexOf(r[2]);
        if (a < 0 || b < 0) throw new Error(`Range ${t}: exon not in reference order (${layout.order.join(", ")})`);
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) toks.push(layout.order[i]);
      } else toks.push(t);
    }
    out.push({ name: name || toks.join("-"), tokens: toks });
  }
  return out;
}

export function matchIsoform(readToks, iso, mode = "full", allowShifted = false) {
  if (readToks.length !== iso.tokens.length) return false;
  for (let i = 0; i < readToks.length; i++) {
    let t = readToks[i];
    if (t.startsWith("?")) return false;
    if (t.endsWith("*")) { if (!allowShifted) return false; t = t.slice(0, -1); }
    const want = iso.tokens[i];
    if (mode === "any" && !want.includes("(")) { if (baseLabel(t) !== baseLabel(want)) return false; }
    else if (t !== want) return false;
  }
  return true;
}

const isGap = (x) => x === "" || x === "-" || x === "." || /^del$/i.test(x);
const normChrom = (c) => String(c).replace(/^chr/i, "").replace(/^MT$/i, "M").toUpperCase();
export const sameChrom = (a, b) => normChrom(a) === normChrom(b);
const VARIANT_HELP = "Use chr:pos (SNP), chr:start-end DEL, chr:pos INS[len], or with alleles: chr:pos:G/A, chr:start-end:CA/DEL, chr:pos:GCA/G, chr-pos-ref-alt.";

export function parseVariant(text) {
  const s = text.trim();
  if (!s) return null;
  const t = s.replace(/(\d),(?=\d{3}\b)/g, "$1");
  let m = t.match(/^(\S+?):(\d+)-(\d+)\s*(DEL)?$/i);
  if (m) return { type: "DEL", chrom: m[1], start: +m[2], end: +m[3], text: s };
  m = t.match(/^(\S+?):(\d+)\s+INS(\d*)$/i);
  if (m) return { type: "INS", chrom: m[1], pos: +m[2], len: m[3] ? +m[3] : null, text: s };
  m = t.match(/^(\S+?):(\d+)(\s+SNP)?$/i);
  if (m) return { type: "SNP", chrom: m[1], pos: +m[2], text: s };
  m = t.match(/^(\S+?)[:-](\d+)(?:-(\d+))?[:\s-]+([A-Za-z.-]*)\s*(?:\/|>|-)\s*([A-Za-z.-]*)$/);
  if (!m) throw new Error(`Cannot read variant "${s}". ${VARIANT_HELP}`);
  const chrom = m[1], pos = +m[2], end = m[3] ? +m[3] : null;
  const ref = isGap(m[4]) ? "" : m[4].toUpperCase(), alt = isGap(m[5]) ? "" : m[5].toUpperCase();
  if (ref.length === 1 && alt.length === 1) return { type: "SNP", chrom, pos, text: s };
  if (!alt) {
    const e = end ?? pos + Math.max(ref.length, 1) - 1;
    if (ref && e - pos + 1 !== ref.length) throw new Error(`"${s}": ${e - pos + 1} positions but ${ref.length} deleted bases. Check the coordinates.`);
    return { type: "DEL", chrom, start: pos, end: e, text: s };
  }
  if (!ref) return { type: "INS", chrom, pos, len: alt.length, bases: alt, text: s };
  if (ref.length > alt.length && ref.startsWith(alt)) return { type: "DEL", chrom, start: pos + alt.length, end: pos + ref.length - 1, text: s };
  if (alt.length > ref.length && alt.startsWith(ref)) return { type: "INS", chrom, pos: pos + ref.length - 1, len: alt.length - ref.length, bases: alt.slice(ref.length), text: s };
  throw new Error(`"${s}": only SNPs, deletions and insertions can be counted (not ${ref}/${alt}). ${VARIANT_HELP}`);
}
function refToQuery(cig, pos, t) {
  let r = pos, q = 0;
  for (const [op, ln] of cig) {
    if ("M=X".includes(op)) { if (t < r + ln) return t >= r ? q + (t - r) : null; r += ln; q += ln; }
    else if (op === "D" || op === "N") { if (t < r + ln) return t >= r ? (op === "N" ? null : q) : null; r += ln; }
    else if (op === "I" || op === "S") q += ln;
  }
  return null;
}

function hapDistance(hap, read) {
  const m = hap.length, n = read.length;
  let prev = new Int32Array(n + 1);
  for (let i = 1; i <= m; i++) {
    const cur = new Int32Array(n + 1);
    cur[0] = i;
    const h = hap[i - 1];
    for (let j = 1; j <= n; j++) {
      const sub = prev[j - 1] + (h === "N" || h === read[j - 1] ? 0 : 1);
      cur[j] = Math.min(sub, prev[j] + 1, cur[j - 1] + 1);
    }
    prev = cur;
  }
  let best = Infinity;
  for (let j = 0; j <= n; j++) if (prev[j] < best) best = prev[j];
  return best;
}

export function refWindow(ref, chrom, a0, b0) {
  if (!ref) return null;
  for (const [name, r] of Object.entries(ref.seqs)) {
    if (!sameChrom(name, chrom)) continue;
    const s = a0 - r.offset, e = b0 - r.offset;
    if (s < 0 || e > r.seq.length) return null;
    return r.seq.slice(s, e);
  }
  return null;
}

function callBySequence(rec, v, opt) {
  const W = opt.flank ?? 12, M = 4;
  let a, b, alleles;
  if (v.type === "SNP") { a = v.pos - 1 - W; b = v.pos + W; }
  else if (v.type === "DEL") { a = v.start - 1 - W; b = v.end + W; }
  else { a = v.pos - W; b = v.pos + W; }
  const refSeq = refWindow(opt.ref, v.chrom, a, b);
  if (!refSeq) return null;
  const cig = rec.cigar();
  const qa = refToQuery(cig, rec.pos, a), qb = refToQuery(cig, rec.pos, b - 1);
  if (qa === null || qb === null) return "not covered";
  const n = rec.lSeq;
  let read = "";
  for (let i = Math.max(0, qa - M); i < Math.min(n, qb + 1 + M); i++) read += rec.base(i);
  if (v.type === "SNP") {
    const k = v.pos - 1 - a;
    alleles = "ACGT".split("").map((x) => [x, refSeq.slice(0, k) + x + refSeq.slice(k + 1)]);
  } else if (v.type === "DEL") {
    alleles = [["REF", refSeq], ["DEL", refSeq.slice(0, W) + refSeq.slice(refSeq.length - W)]];
  } else {
    const ins = v.bases || "N".repeat(v.len || 1);
    alleles = [["REF", refSeq], ["INS", refSeq.slice(0, W) + ins + refSeq.slice(W)]];
  }
  const d = alleles.map(([lab, h]) => [lab, hapDistance(h, read)]).sort((x, y) => x[1] - y[1]);
  return d[1][1] - d[0][1] >= 1 ? d[0][0] : "unclear";
}

export function callAllele(rec, v, refName, opt = {}) {
  if (opt.ref && opt.method !== "base" && sameChrom(refName, v.chrom)) {
    const r = callBySequence(rec, v, opt);
    if (r !== null) return r;
  }
  const window = opt.window ?? 5, lenTol = opt.lenTol ?? 1, minBq = opt.minBq ?? 0;
  if (!sameChrom(refName, v.chrom)) return "not covered";
  const cig = rec.cigar();
  let r = rec.pos, q = 0;
  if (v.type === "SNP") {
    const t = v.pos - 1;
    for (const [op, ln] of cig) {
      if ("M=X".includes(op)) {
        if (t >= r && t < r + ln) {
          const qi = q + (t - r);
          if (rec.qual(qi) !== 255 && rec.qual(qi) < minBq) return "low quality";
          return rec.base(qi);
        }
        r += ln; q += ln;
      } else if (op === "D" || op === "N") {
        if (t >= r && t < r + ln) return op === "D" ? "DEL" : "not covered";
        r += ln;
      } else if (op === "I" || op === "S") q += ln;
      if (r > t) break;
    }
    return "not covered";
  }
  if (v.type === "DEL") {
    const s0 = v.start - 1, L = v.end - v.start + 1;
    let hit = false, other = false;
    for (const [op, ln] of cig) {
      if (op === "D" || op === "N") {
        const overlaps = r < s0 + L && r + ln > s0;
        if (Math.abs(r - s0) <= window && Math.abs(ln - L) <= lenTol) hit = true;
        else if (overlaps && op === "D" && ln >= 3) other = true;
        else if (overlaps && op === "N") return "not covered";
        r += ln;
      } else if ("M=X".includes(op)) r += ln;
    }
    if (hit) return "DEL";
    const e = refEnd(rec);
    if (rec.pos > s0 - 1 || e < s0 + L + 1) return "not covered";
    return other ? "other deletion" : "REF";
  }
  if (v.type === "INS") {
    const p0 = v.pos;
    for (const [op, ln] of cig) {
      if (op === "I") {
        if (Math.abs(r - p0) <= window && (v.len === null || Math.abs(ln - v.len) <= lenTol)) return "INS";
      } else if ("M=XDN".includes(op)) r += ln;
    }
    const e = refEnd(rec);
    if (rec.pos > p0 - 1 || e < p0 + 1) return "not covered";
    return "REF";
  }
  return "not covered";
}

const PALETTE = ["#2e6fb5", "#e3812b", "#3a9a5b", "#c8424b", "#8a63b8", "#8c5a44", "#d470b4", "#7a7a7a",
  "#b0b336", "#2fb0c2", "#9ec4ea", "#f3b67c", "#98d39a", "#f0959a", "#c5b0d9", "#c49c90", "#f5b8db",
  "#bcbd7a", "#9fdbe5", "#1f4e86", "#a1561a", "#226b3c", "#8c2a31", "#5e3f85"];
const ALLELE_COLORS = { A: "#3a9a5b", C: "#2e6fb5", G: "#e3a72b", T: "#c8424b", N: "#999999", DEL: "#555555",
  INS: "#8a63b8", REF: "#2e6fb5", "other deletion": "#bbbbbb", "low quality": "#dddddd" };
export const colorFor = (cat, i) => (cat === "Other" || cat === "Other structures" ? "#c4c4c4" : ALLELE_COLORS[cat] || PALETTE[i % PALETTE.length]);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function stackedBarSvg({ title, samples, cats, counts, note = "", diagrams = null, layout = null, ylab = "% of reads" }) {
  const tot = samples.map((s) => cats.reduce((a, c) => a + (counts[c]?.[s] || 0), 0));
  const bw = 46, gap = 22, left = 60, top = 40, H = 260;
  const legendX = left + samples.length * (bw + gap) + 20;
  const legendW = Math.max(180, 7 * Math.max(...cats.map((c) => c.length), 10));
  const diagH = diagrams ? 22 * cats.length + 30 : 0;
  const W = legendX + legendW + 10, Htot = top + H + 90 + diagH + (note ? 24 : 0);
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${Htot}" viewBox="0 0 ${W} ${Htot}" font-family="IBM Plex Sans, Arial, sans-serif" font-size="11">`,
    `<rect width="100%" height="100%" fill="white"/>`, `<text x="${left}" y="22" font-size="13" font-weight="bold">${esc(title)}</text>`];
  for (let k = 0; k <= 4; k++) {
    const y = top + H - (k * H) / 4;
    out.push(`<line x1="${left - 4}" x2="${legendX - 14}" y1="${y}" y2="${y}" stroke="#e5e5e5"/>`,
      `<text x="${left - 8}" y="${y + 4}" text-anchor="end">${k * 25}</text>`);
  }
  out.push(`<text transform="translate(16 ${top + H / 2}) rotate(-90)" text-anchor="middle">${esc(ylab)}</text>`);
  samples.forEach((s, i) => {
    const x = left + i * (bw + gap);
    let y = top + H;
    cats.forEach((c, j) => {
      const n = counts[c]?.[s] || 0;
      if (!tot[i] || !n) return;
      const h = (n / tot[i]) * H;
      y -= h;
      out.push(`<rect x="${x}" y="${y.toFixed(2)}" width="${bw}" height="${h.toFixed(2)}" fill="${colorFor(c, j)}" stroke="white" stroke-width="0.6"><title>${esc(c)}: ${n} reads (${((100 * n) / tot[i]).toFixed(1)}%)</title></rect>`);
      if (h > 22) out.push(`<text x="${x + bw / 2}" y="${(y + h / 2 + 4).toFixed(1)}" text-anchor="middle" font-size="9.5" fill="white">${((100 * n) / tot[i]).toFixed(0)}%</text>`);
    });
    out.push(`<text x="${x + bw / 2}" y="${top + H + 14}" text-anchor="middle" font-size="9.5">n=${tot[i]}</text>`,
      `<text transform="translate(${x + bw / 2 + 4} ${top + H + 26}) rotate(-45)" text-anchor="end">${esc(s)}</text>`);
  });
  cats.forEach((c, j) => {
    const y = top + 6 + j * 18;
    out.push(`<rect x="${legendX}" y="${y}" width="12" height="12" fill="${colorFor(c, j)}"/>`,
      `<text x="${legendX + 18}" y="${y + 10}">${esc(c)}</text>`);
  });
  let yy = top + H + 90;
  if (diagrams && layout) {
    out.push(`<text x="${left}" y="${yy}" font-size="10" fill="#555">Exon structure (box width = exon length)</text>`);
    const maxLen = Math.max(1, ...cats.map((c) => (diagrams[c] || []).reduce((a, t) => a + (layout.len[t.replace(/\*$/, "")] || 60), 0)));
    const scale = (W - left - 160) / maxLen;
    cats.forEach((c, j) => {
      const toks = diagrams[c];
      const y = yy + 12 + j * 22;
      out.push(`<rect x="${left - 40}" y="${y}" width="10" height="10" fill="${colorFor(c, j)}"/>`);
      if (!toks) { out.push(`<text x="${left - 24}" y="${y + 9}" font-size="10">${esc(c)}</text>`); return; }
      let x = left - 24;
      const refSet = new Set(layout.refRows.map((r) => r.label));
      for (const t of toks) {
        const w = Math.max(14, (layout.len[t.replace(/\*$/, "")] || 60) * scale);
        out.push(`<rect x="${x.toFixed(1)}" y="${y - 2}" width="${(w - 2).toFixed(1)}" height="14" fill="${refSet.has(t) ? "#2e6fb5" : "#c8424b"}"/>`,
          `<text x="${(x + w / 2).toFixed(1)}" y="${y + 9}" font-size="8.5" fill="white" text-anchor="middle">${esc(t)}</text>`);
        x += w;
      }
    });
    yy += diagH;
  }
  if (note) out.push(`<text x="${left}" y="${yy + 4}" font-size="10" fill="#555">${esc(note)}</text>`);
  out.push("</svg>");
  return out.join("");
}

export function toTsv(rows) {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  return [cols.join("\t"), ...rows.map((r) => cols.map((c) => r[c]).join("\t"))].join("\n") + "\n";
}

export const sampleNameFromFile = (name) =>
  name.split("/").pop().replace(/\.3_trimmed_clean\.bam$/i, "").replace(/\.bam$/i, "");

export function scanStructures(bams, layout, top = 40) {
  const counts = new Map();
  for (const { sample, bam } of bams) {
    for (const rec of records(bam)) {
      if (!isPrimaryMapped(rec)) continue;
      const s = readTokens(rec, layout).join("-");
      if (!counts.has(s)) counts.set(s, {});
      const c = counts.get(s); c[sample] = (c[sample] || 0) + 1;
    }
  }
  const rows = [...counts.entries()].map(([s, c]) => ({ structure: s, total: Object.values(c).reduce((a, b) => a + b, 0), perSample: c }));
  rows.sort((a, b) => b.total - a.total);
  return rows.slice(0, top);
}

export function pullReads(bams, layout, isoforms, opt = {}) {
  const mode = opt.mode || "full", allowShifted = !!opt.allowShifted, variant = opt.variant || null;
  const keep = opt.keepAlleles && opt.keepAlleles.length ? new Set(opt.keepAlleles) : null;
  const counts = {}, recs = {}, summary = [], alleleRows = [];
  for (const { sample, bam } of bams) {
    let total = 0, matchedAny = 0;
    const perIso = {}, notCov = {};
    for (const rec of records(bam)) {
      if (!isPrimaryMapped(rec)) continue;
      total++;
      const toks = readTokens(rec, layout);
      const iso = isoforms.find((i) => matchIsoform(toks, i, mode, allowShifted));
      if (!iso) continue;
      matchedAny++;
      perIso[iso.name] = (perIso[iso.name] || 0) + 1;
      let key = iso.name;
      if (variant) {
        const a = callAllele(rec, variant, bam.refs[rec.refID].name, opt);
        if (a === "not covered" || a === "low quality") { notCov[iso.name] = (notCov[iso.name] || 0) + 1; }
        alleleRows.push([sample, iso.name, a]);
        if (a === "not covered" || a === "low quality" || (keep && !keep.has(a))) continue;
        key = `${iso.name} | ${a}`;
      }
      (counts[key] ||= {})[sample] = ((counts[key] || {})[sample] || 0) + 1;
      ((recs[key] ||= {})[sample] ||= []).push(rec);
    }
    for (const iso of isoforms) {
      summary.push({ sample, isoform: iso.name, chain: iso.tokens.join("-"), primary_reads: total,
        isoform_reads: perIso[iso.name] || 0,
        pct_of_reads: total ? +((100 * (perIso[iso.name] || 0)) / total).toFixed(2) : 0,
        isoform_reads_not_covering_variant: variant ? notCov[iso.name] || 0 : "",
        pulled_reads: Object.keys(counts).filter((k) => k === iso.name || k.startsWith(iso.name + " | ")).reduce((a, k) => a + (counts[k][sample] || 0), 0) });
    }
    (counts["Other structures"] ||= {})[sample] = total - matchedAny;
  }
  const at = new Map();
  for (const [s, i, a] of alleleRows) { const k = `${s}\t${i}\t${a}`; at.set(k, (at.get(k) || 0) + 1); }
  const alleleTable = [...at.entries()].map(([k, n]) => { const [sample, isoform, allele] = k.split("\t"); return { sample, isoform, allele, reads: n }; });
  return { counts, recs, summary, alleleTable };
}

export function alleleUsage(bams, layout, variant, opt = {}) {
  const counts = {}, rows = [];
  const alleles = new Set();
  for (const { sample, bam } of bams) {
    const c = {};
    let used = 0;
    for (const rec of records(bam)) {
      if (!isPrimaryMapped(rec)) continue;
      if (opt.isoform && !matchIsoform(readTokens(rec, layout), opt.isoform, opt.mode || "full", !!opt.allowShifted)) continue;
      used++;
      const a = callAllele(rec, variant, bam.refs[rec.refID].name, opt);
      c[a] = (c[a] || 0) + 1;
    }
    const skip = (a) => a === "not covered" || a === "low quality" || a === "unclear";
    const covering = Object.entries(c).filter(([a]) => !skip(a)).reduce((x, [, n]) => x + n, 0);
    for (const [a, n] of Object.entries(c)) {
      if (!skip(a)) { alleles.add(a); (counts[a] ||= {})[sample] = n; }
    }
    for (const [a, n] of Object.entries(c).sort((x, y) => y[1] - x[1])) {
      const isCov = !skip(a);
      rows.push({ sample, allele: a, reads: n, pct_of_covering_reads: isCov && covering ? +((100 * n) / covering).toFixed(2) : "", reads_examined: used, covering_reads: covering });
    }
  }
  const order = ["A", "C", "G", "T", "REF", "DEL", "INS", "other deletion", "N"];
  const cats = [...alleles].sort((a, b) => (order.indexOf(a) + 99 * (order.indexOf(a) < 0)) - (order.indexOf(b) + 99 * (order.indexOf(b) < 0)));
  return { counts, cats, rows };
}
