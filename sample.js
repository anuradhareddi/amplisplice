import { runWasi } from "./wasi.js";
import { makePrimerMatcher } from "./primers.js";
import { parseCigar, readBlocks, rescueSoftClips } from "./mapcore.js";
import { encodeRecord, appendTagZ, bamHeader, BamWriter, concatBytes, deflateRaw, inflateRaw } from "./bam.js";

const enc = new TextEncoder();

function lineReader(onLine) {
  const dec = new TextDecoder();
  let rest = "";
  return {
    push(u8) {
      const text = rest + dec.decode(u8, { stream: true });
      const lines = text.split("\n");
      rest = lines.pop();
      for (const l of lines) onLine(l);
    },
    end() { rest += dec.decode(); if (rest) onLine(rest); rest = ""; },
  };
}

export async function phase1(job, modules, log = () => {}) {
  const { sample, files, ref, st, allEx } = job;
  const inputs = {}, args = ["fqprep", String(st.min_mean_q), "/q.fastq"];
  files.forEach((f, i) => { const n = `in${i}.fq`; inputs[n] = f.data; args.push("/" + n); });

  log(`${sample}: filtering`);
  const match = makePrimerMatcher(st.fwd_primer, st.rev_primer, st.primer_error, st.trim_primers);
  const kept = [];
  let nPrimer = 0, rec = [];
  const fq = lineReader((l) => {
    rec.push(l);
    if (rec.length < 4) return;
    const [h, s, , q] = rec;
    rec = [];
    const m = match(s, q);
    if (!m) return;
    nPrimer++;
    kept.push(enc.encode(`${h.split(/\s/)[0]}\n${m.seq}\n+\n${m.qual}\n`));
  });
  let counts = "";
  const r1 = runWasi(modules.fqprep, args, inputs, (fd, line) => { if (fd === 1) counts += line; else log(`${sample}: ${line}`); },
    (name, u8) => { if (name === "q.fastq") fq.push(u8); });
  fq.end();
  if (r1.code !== 0) throw new Error(`${sample}: could not read the FASTQ file(s).`);
  const [nRaw, nQ] = counts.trim().split("\t").map(Number);
  const filt = { sample, raw_reads: nRaw, pass_quality: nQ, pass_primers: nPrimer, pct_pass_primers: nRaw ? Math.round((100 * nPrimer / nRaw) * 100) / 100 : 0 };

  log(`${sample}: aligning ${nPrimer} reads`);
  const reads = concatBytes(kept);
  kept.length = 0;
  const refIndex = new Map(ref.refs.map((r, i) => [r.name, i]));
  const offsets = new Map(ref.refs.map((r) => [r.name, ref.seqs[r.name] ? ref.seqs[r.name].offset : 0]));
  const stats = { records: 0, unmapped: 0, secondary_or_supplementary: 0, chimeric: 0, soft_clip_too_long: 0, clean: 0 };
  const recs = [];
  let pg = "";
  const sam = lineReader((l) => {
    if (!l) return;
    if (l[0] === "@") { if (l.startsWith("@PG")) pg = l; return; }
    const f = l.split("\t");
    stats.records++;
    const flag = +f[1];
    if (flag & 4) { stats.unmapped++; return; }
    if (flag & (256 | 2048)) { stats.secondary_or_supplementary++; return; }
    const tags = f.slice(11);
    if (tags.some((t) => t.startsWith("SA:Z:"))) { stats.chimeric++; return; }
    const ops = parseCigar(f[5]);
    const left = ops.length && ops[0][0] === 4 ? ops[0][1] : 0;
    const right = ops.length && ops[ops.length - 1][0] === 4 ? ops[ops.length - 1][1] : 0;
    if (left > st.max_soft_clip || right > st.max_soft_clip) { stats.soft_clip_too_long++; return; }
    stats.clean++;
    const off = offsets.get(f[2]) || 0;
    const pos0 = +f[3] - 1 + off;
    let end0 = pos0;
    for (const [op, ln] of ops) if (op === 0 || op === 2 || op === 3 || op === 7 || op === 8) end0 += ln;
    let bl = readBlocks(pos0, ops, st.min_intron);
    bl = rescueSoftClips(ops, f[9], bl, allEx, ref, ref.chrom, st);
    let info = null;
    if (bl.length) {
      const j = [];
      for (let i = 0; i + 1 < bl.length; i++) j.push(bl[i][1], bl[i + 1][0]);
      info = { j, s: bl[0][0], e: bl[bl.length - 1][1] };
    }
    const raw = encodeRecord({ qname: f[0], flag, rname: f[2], mapq: +f[4], rnext: f[6], pnext0: +f[7] - 1 + (f[6] === "=" ? off : 0), tlen: +f[8], seq: f[9], qual: f[10], tags },
      refIndex, ops, pos0, end0);
    recs.push({ refID: refIndex.get(f[2]), pos: pos0, rev: flag & 16 ? 1 : 0, end: end0, raw, info, i: recs.length });
  });
  let mapped = 0;
  const r2 = runWasi(modules.minimap2, ["minimap2", "-ax", "splice", "-s", "80", "-G", "200k", "--secondary=no", "-t", "1", "-K", "10M", ...(ref.juncBed && ref.juncBed.trim() ? ["--junc-bed", "/junc.bed"] : []), "-o", "/out.sam", "/ref.fa", "/reads.fq"],
    { "ref.fa": ref.fasta, "reads.fq": reads, "junc.bed": new TextEncoder().encode(ref.juncBed || "") }, (fd, line) => {
      const m = /mapped (\d+) sequences/.exec(line);
      if (m) { mapped += +m[1]; log(`${sample}: aligned ${mapped.toLocaleString("en")} of ${nPrimer.toLocaleString("en")} reads`); }
    }, (name, u8) => sam.push(u8));
  sam.end();
  if (r2.code !== 0) throw new Error(`${sample}: alignment failed (minimap2 exit ${r2.code}).`);
  recs.sort((a, b) => a.refID - b.refID || a.pos - b.pos || a.rev - b.rev || a.i - b.i);
  const aln = { sample, ...stats };

  const chunks = [];
  let batch = [], size = 0;
  for (const r of recs) {
    batch.push(r.raw); size += r.raw.length;
    if (size > 8 << 20) { chunks.push(await deflateRaw(concatBytes(batch))); batch = []; size = 0; }
  }
  if (batch.length) chunks.push(await deflateRaw(concatBytes(batch)));
  const header = "@HD\tVN:1.6\tSO:coordinate\n" + ref.refs.map((r) => `@SQ\tSN:${r.name}\tLN:${r.len}\n`).join("") + (pg ? pg + "\n" : "");
  const state = {
    chunks, header, refs: ref.refs,
    refID: Int32Array.from(recs, (r) => r.refID), pos: Int32Array.from(recs, (r) => r.pos), end: Int32Array.from(recs, (r) => r.end),
  };
  return { result: { filt, aln, reads: recs.map((r) => r.info) }, state };
}

export async function phase2(state, structIds, structNames) {
  const w = new BamWriter(bamHeader(state.header, state.refs), state.refs.length);
  let k = 0;
  for (const c of state.chunks) {
    const u = await inflateRaw(c);
    const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    let p = 0;
    while (p < u.length) {
      const n = dv.getInt32(p, true) + 4;
      const raw = appendTagZ(u.subarray(p, p + n), "XE", structNames[structIds[k]]);
      w.add(raw, state.refID[k], state.pos[k], state.end[k], true);
      p += n; k++;
    }
    await w.flushPending(false);
  }
  return w.finish();
}
