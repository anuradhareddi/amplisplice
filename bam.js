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

export function concatBytes(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0), out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export function reg2bin(beg, end) {
  end -= 1;
  if (beg >> 14 === end >> 14) return ((1 << 15) - 1) / 7 + (beg >> 14);
  if (beg >> 17 === end >> 17) return ((1 << 12) - 1) / 7 + (beg >> 17);
  if (beg >> 20 === end >> 20) return ((1 << 9) - 1) / 7 + (beg >> 20);
  if (beg >> 23 === end >> 23) return ((1 << 6) - 1) / 7 + (beg >> 23);
  if (beg >> 26 === end >> 26) return ((1 << 3) - 1) / 7 + (beg >> 26);
  return 0;
}

const NT = { "=": 0, A: 1, C: 2, M: 3, G: 4, R: 5, S: 6, V: 7, T: 8, W: 9, Y: 10, H: 11, K: 12, D: 13, B: 14, N: 15 };
const enc = new TextEncoder();

class Buf {
  constructor(n = 256) { this.u = new Uint8Array(n); this.dv = new DataView(this.u.buffer); this.n = 0; }
  need(k) {
    if (this.n + k <= this.u.length) return;
    let m = this.u.length * 2; while (m < this.n + k) m *= 2;
    const u = new Uint8Array(m); u.set(this.u.subarray(0, this.n)); this.u = u; this.dv = new DataView(u.buffer);
  }
  i8(v) { this.need(1); this.dv.setInt8(this.n, v); this.n += 1; }
  u8(v) { this.need(1); this.u[this.n++] = v; }
  i16(v) { this.need(2); this.dv.setInt16(this.n, v, true); this.n += 2; }
  u16(v) { this.need(2); this.dv.setUint16(this.n, v, true); this.n += 2; }
  i32(v) { this.need(4); this.dv.setInt32(this.n, v, true); this.n += 4; }
  u32(v) { this.need(4); this.dv.setUint32(this.n, v, true); this.n += 4; }
  f32(v) { this.need(4); this.dv.setFloat32(this.n, v, true); this.n += 4; }
  bytes(b) { this.need(b.length); this.u.set(b, this.n); this.n += b.length; }
  done() { return this.u.slice(0, this.n); }
}

function putInt(b, v) {
  if (v < 0) {
    if (v >= -128) { b.u8(99); b.i8(v); } else if (v >= -32768) { b.u8(115); b.i16(v); } else { b.u8(105); b.i32(v); }
  } else if (v <= 255) { b.u8(67); b.u8(v); } else if (v <= 65535) { b.u8(83); b.u16(v); } else { b.u8(73); b.u32(v); }
}

export function encodeRecord(f, refIndex, cigarOps, pos0, end0) {
  const b = new Buf(64 + f.seq.length * 2);
  b.i32(0);
  const refID = f.rname === "*" ? -1 : refIndex.get(f.rname);
  b.i32(refID); b.i32(pos0);
  const name = enc.encode(f.qname);
  b.u8(name.length + 1); b.u8(f.mapq);
  b.u16(refID < 0 ? 4680 : reg2bin(pos0, Math.max(end0, pos0 + 1)));
  b.u16(cigarOps.length); b.u16(f.flag);
  const seq = f.seq === "*" ? "" : f.seq;
  b.i32(seq.length);
  const nref = f.rnext === "*" ? -1 : f.rnext === "=" ? refID : refIndex.get(f.rnext) ?? -1;
  b.i32(nref); b.i32(f.pnext0); b.i32(f.tlen);
  b.bytes(name); b.u8(0);
  for (const [op, ln] of cigarOps) b.u32(((ln << 4) | op) >>> 0);
  for (let i = 0; i < seq.length; i += 2) b.u8(((NT[seq[i]] ?? 15) << 4) | (i + 1 < seq.length ? NT[seq[i + 1]] ?? 15 : 0));
  if (f.qual === "*") for (let i = 0; i < seq.length; i++) b.u8(255);
  else for (let i = 0; i < seq.length; i++) b.u8(f.qual.charCodeAt(i) - 33);
  for (const t of f.tags) {
    const tag = t.slice(0, 2), type = t[3], val = t.slice(5);
    b.u8(tag.charCodeAt(0)); b.u8(tag.charCodeAt(1));
    if (type === "i") putInt(b, parseInt(val, 10));
    else if (type === "f") { b.u8(102); b.f32(parseFloat(val)); }
    else if (type === "A") { b.u8(65); b.u8(val.charCodeAt(0)); }
    else if (type === "Z" || type === "H") { b.u8(type.charCodeAt(0)); b.bytes(enc.encode(val)); b.u8(0); }
    else if (type === "B") {
      const [sub, ...vals] = val.split(",");
      b.u8(66); b.u8(sub.charCodeAt(0)); b.i32(vals.length);
      for (const v of vals) {
        const x = Number(v);
        if (sub === "c") b.i8(x); else if (sub === "C") b.u8(x); else if (sub === "s") b.i16(x); else if (sub === "S") b.u16(x);
        else if (sub === "i") b.i32(x); else if (sub === "I") b.u32(x); else b.f32(x);
      }
    }
  }
  const out = b.done();
  new DataView(out.buffer).setInt32(0, out.length - 4, true);
  return out;
}

export function appendTagZ(raw, tag, value) {
  const v = enc.encode(value);
  const out = new Uint8Array(raw.length + 4 + v.length);
  out.set(raw, 0);
  let o = raw.length;
  out[o++] = tag.charCodeAt(0); out[o++] = tag.charCodeAt(1); out[o++] = 90;
  out.set(v, o); o += v.length; out[o] = 0;
  new DataView(out.buffer).setInt32(0, out.length - 4, true);
  return out;
}

export function bamHeader(text, refs) {
  const b = new Buf(1024);
  b.bytes(new Uint8Array([66, 65, 77, 1]));
  const t = enc.encode(text);
  b.i32(t.length); b.bytes(t);
  b.i32(refs.length);
  for (const r of refs) { const n = enc.encode(r.name); b.i32(n.length + 1); b.bytes(n); b.u8(0); b.i32(r.len); }
  return b.done();
}

const BLOCK = 65280;
const BGZF_EOF = new Uint8Array([31, 139, 8, 4, 0, 0, 0, 0, 0, 255, 6, 0, 66, 67, 2, 0, 27, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

export class BamWriter {
  constructor(header, nRefs) {
    this.nRefs = nRefs;
    this.cur = new Uint8Array(BLOCK); this.curN = 0; this.total = 0;
    this.pending = []; this.out = []; this.coff = []; this.c = 0; this.meta = [];
    this.work = Promise.resolve();
    this.write(header);
  }
  write(bytes) {
    let i = 0;
    while (i < bytes.length) {
      const k = Math.min(BLOCK - this.curN, bytes.length - i);
      this.cur.set(bytes.subarray(i, i + k), this.curN);
      this.curN += k; i += k; this.total += k;
      if (this.curN === BLOCK) { this.pending.push(this.cur); this.cur = new Uint8Array(BLOCK); this.curN = 0; }
    }
  }
  add(raw, refID, pos, end, mapped) {
    const uoff = this.total;
    this.write(raw);
    this.meta.push([uoff, this.total, refID, pos, Math.max(end, pos + 1), mapped]);
  }
  async flushPending(force) {
    if (force && this.curN) { this.pending.push(this.cur.slice(0, this.curN)); this.curN = 0; }
    while (this.pending.length >= (force ? 1 : 64)) {
      const part = this.pending.splice(0, 64);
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
        this.coff.push(this.c); this.c += blk.length; this.out.push(blk);
      });
    }
  }
  async finish() {
    await this.flushPending(true);
    const coff = this.coff, end = this.c;
    const voff = (uo) => { const b = Math.floor(uo / BLOCK), w = uo % BLOCK; return b >= coff.length ? end * 65536 : coff[b] * 65536 + w; };
    const refIdx = Array.from({ length: this.nRefs }, () => ({ bins: new Map(), lin: [], beg: null, endv: null, nm: 0, nu: 0 }));
    for (const [uoff, uend, refID, pos, e, mapped] of this.meta) {
      if (refID < 0) continue;
      const R = refIdx[refID], vb = voff(uoff), ve = voff(uend), bin = reg2bin(pos, e);
      if (!R.bins.has(bin)) R.bins.set(bin, []);
      const ch = R.bins.get(bin);
      if (ch.length && ch[ch.length - 1][1] === vb) ch[ch.length - 1][1] = ve; else ch.push([vb, ve]);
      for (let w = pos >> 14; w <= (e - 1) >> 14; w++) if (R.lin[w] === undefined || vb < R.lin[w]) R.lin[w] = vb;
      if (R.beg === null) R.beg = vb;
      R.endv = ve;
      if (mapped) R.nm++; else R.nu++;
    }
    const b = new Buf(4096);
    const u64 = (v) => { b.u32(v % 4294967296); b.u32(Math.floor(v / 4294967296)); };
    b.bytes(new Uint8Array([66, 65, 73, 1]));
    b.u32(this.nRefs);
    for (const R of refIdx) {
      b.u32(R.bins.size + (R.beg !== null ? 1 : 0));
      for (const [bin, chunks] of [...R.bins.entries()].sort((x, y) => x[0] - y[0])) {
        b.u32(bin); b.u32(chunks.length);
        for (const [x, y] of chunks) { u64(x); u64(y); }
      }
      if (R.beg !== null) { b.u32(37450); b.u32(2); u64(R.beg); u64(R.endv); u64(R.nm); u64(R.nu); }
      let last = 0;
      const lin = [];
      for (let i = 0; i < R.lin.length; i++) { if (R.lin[i] !== undefined) last = R.lin[i]; lin.push(R.lin[i] === undefined ? last : R.lin[i]); }
      b.u32(lin.length);
      for (const v of lin) u64(v);
    }
    u64(0);
    return { bam: new Blob([...this.out, BGZF_EOF]), bai: new Blob([b.done()]) };
  }
}
