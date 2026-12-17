import { VERSION, safeName, orderSamples, parseFasta, parseGtf, parseBed, numberExons, chooseRefTranscript, allExons, analyse, report, tsv } from "./mapcore.js";
import { readZip } from "./core.js";

const FASTQ_RE = /\.(fastq|fq)(\.gz)?$/i;

export async function collectSamples(fileList) {
  const samples = new Map();
  const add = (name, entry) => { const k = safeName(name); if (!samples.has(k)) samples.set(k, []); samples.get(k).push(entry); };
  for (const f of fileList) {
    const n = f.name;
    if (/\.zip$/i.test(n)) {
      const entries = await readZip(new Uint8Array(await f.arrayBuffer()));
      const fq = entries.filter((e) => FASTQ_RE.test(e.name) && !e.name.split("/").pop().startsWith(".")).sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const e of fq) {
        const parts = e.name.split("/").filter(Boolean);
        add(parts.length > 1 ? parts[parts.length - 2] : parts[0].replace(FASTQ_RE, ""), { name: e.name, get: () => e.data() });
      }
    } else if (FASTQ_RE.test(n)) add(n.replace(FASTQ_RE, ""), { name: n, get: async () => new Uint8Array(await f.arrayBuffer()) });
  }
  return samples;
}

export function customReference(fastaText, annText, annName, st) {
  const seqs = parseFasta(fastaText);
  if (!seqs.size) throw new Error("The custom FASTA has no sequences.");
  const tx = /\.bed(\.gz)?$/i.test(annName) ? parseBed(annText) : parseGtf(annText, null, true);
  if (!tx.size) throw new Error("No exon lines found in the custom annotation.");
  for (const t of tx.values()) if (!seqs.has(t.chrom))
    throw new Error(`Annotation sequence name '${t.chrom}' is not in the FASTA (FASTA has: ${[...seqs.keys()].sort().join(", ")}).`);
  const fasta = new TextEncoder().encode([...seqs].map(([n, s]) => `>${n}\n${s}\n`).join(""));
  return finishReference({ tx, fasta, seqs: Object.fromEntries([...seqs].map(([n, s]) => [n, { seq: s, offset: 0 }])),
    refs: [...seqs].map(([n, s]) => ({ name: n, len: s.length })), source: `custom: ${st.custom_fasta} + ${annName}`, fastaName: st.custom_fasta }, st);
}

export function finishReference({ tx, fasta, seqs, refs, source, fastaName }, st) {
  for (const t of tx.values()) numberExons(t);
  const refTid = chooseRefTranscript(tx, st.transcript_id);
  const rt = tx.get(refTid);
  let geneName = st.gene_label || rt.gene_name || "gene";
  if (geneName === "custom" && fastaName) geneName = fastaName.split("/").pop().split(".")[0];
  return { fasta, seqs, refs, transcripts: tx, ref_tid: refTid, chrom: rt.chrom, strand: rt.strand, gene_id: rt.gene_id || "", gene_name: geneName, source };
}

export function annotationBed12(ref) {
  const lines = [];
  for (const t of ref.transcripts.values()) {
    const off = ref.seqs[t.chrom] ? ref.seqs[t.chrom].offset : 0;
    const ex = t.exons.map(([s, e]) => [s - 1 - off, e - off]).sort((a, b) => a[0] - b[0]);
    if (ex.length < 2 || ex[0][0] < 0) continue;
    const s0 = ex[0][0], e0 = ex[ex.length - 1][1];
    lines.push([t.chrom, s0, e0, t.tid, 0, t.strand, s0, s0, 0, ex.length,
      ex.map(([a, b]) => b - a).join(",") + ",", ex.map(([a]) => a - s0).join(",") + ","].join("\t"));
  }
  return lines.join("\n") + "\n";
}

export function referenceFiles(ref) {
  const fa = Object.entries(ref.seqs).map(([n, r]) => `>${n}\n${r.seq.replace(/(.{60})/g, "$1\n").replace(/\n$/, "")}\n`).join("");
  return { "reference/reference.fa": fa, "reference/reference.json": JSON.stringify(Object.fromEntries(Object.entries(ref.seqs).map(([n, r]) => [n, r.offset])), null, 2) };
}

export async function runMap({ samples, st, ref, exec, log, progress = () => {} }) {
  const t0 = Date.now();
  if (!st.fwd_primer || !st.rev_primer) throw new Error("Enter both primer sequences (5'->3').");
  if (!samples.size) throw new Error("No FASTQ files found (.fastq/.fq, optionally .gz, or a ZIP of them).");
  const gene = safeName(st.gene_label || ref.gene_name);
  const names = orderSamples([...samples.keys()], st.sample_order);
  const rt = ref.transcripts.get(ref.ref_tid);
  log(`Reference: ${ref.source}; ${ref.transcripts.size} transcript(s); exon numbers from ${rt.name} (${rt.exons.length} exons, strand ${rt.strand})`);
  log(`${names.length} sample(s): ${names.join(", ")}`);
  const allEx = allExons(ref);
  const juncBed = annotationBed12(ref);
  const workerRef = { fasta: ref.fasta, seqs: ref.seqs, refs: ref.refs, chrom: ref.chrom, juncBed };
  const stPlain = { ...st };
  let done = 0;
  progress(0, names.length);
  const phase1 = new Map();
  await Promise.all(names.map(async (s) => {
    const r = await exec.phase1(s, { sample: s, files: samples.get(s), ref: workerRef, st: stPlain, allEx });
    phase1.set(s, r);
    progress(++done, names.length);
  }));
  const files = {};
  files["read_filter_stats.tsv"] = tsv(["sample", "raw_reads", "pass_quality", "pass_primers", "pct_pass_primers"],
    names.map((s) => { const f = phase1.get(s).filt; return { ...f, pct_pass_primers: Number.isInteger(f.pct_pass_primers) ? f.pct_pass_primers.toFixed(1) : f.pct_pass_primers }; }));
  files["alignment_stats.tsv"] = tsv(["sample", "records", "unmapped", "secondary_or_supplementary", "chimeric", "soft_clip_too_long", "clean"], names.map((s) => phase1.get(s).aln));

  log("Building splice chains");
  const { files: f2, perRead } = analyse({ names, phase1, ref, st: { ...st, __gene: gene } });
  Object.assign(files, f2);
  log("Writing BAM files");
  await Promise.all(names.map(async (s) => {
    const list = [...new Set(perRead.get(s))];
    const id = new Map(list.map((x, i) => [x, i]));
    const ids = Int32Array.from(perRead.get(s), (x) => id.get(x));
    const { bam, bai } = await exec.phase2(s, ids, list);
    files[`01_bam/${s}.3_trimmed_clean.bam`] = bam;
    files[`01_bam/${s}.3_trimmed_clean.bam.bai`] = bai;
  }));
  const info = { tool: "AmpliSplice Map", version: VERSION, date: new Date().toISOString().slice(0, 19).replace("T", " "),
    gene, reference: ref.source, reference_transcript: ref.ref_tid, strand: ref.strand, chrom: ref.chrom, samples: names,
    settings: { ...st }, runtime_s: Math.round((Date.now() - t0) / 100) / 10, exon_table: `02_isoform_usage/${gene}_exon_variants.tsv`,
    aligner: "minimap2 2.31-r1302 (WebAssembly), -ax splice -s 80 -G 200k --secondary=no --junc-bed <annotated junctions>" };
  files["run_info.json"] = JSON.stringify(info, null, 2);
  Object.assign(files, referenceFiles(ref));
  const rep = report(files, log);
  return { files, rep, gene };
}

export function refilterFiles(files, { min_reads, min_pct, min_samples, max_structures, sample_order }, log) {
  if (!files["run_info.json"]) throw new Error("This ZIP has no run_info.json - is it an AmpliSplice Map results ZIP?");
  const info = JSON.parse(files["run_info.json"]);
  const gene = info.gene;
  if (files[`02_isoform_usage/${gene}_structure_reads.tsv`] === undefined)
    throw new Error("Results are from an older version without saved per-structure counts; run once more.");
  const st = info.settings;
  for (const [k, v] of Object.entries({ min_reads, min_pct, min_samples, max_structures })) if (v !== undefined && v !== null && v !== "") st[k] = Number(v);
  if (sample_order) { st.sample_order = sample_order; info.samples = orderSamples(info.samples, sample_order); }
  info.refiltered = new Date().toISOString().slice(0, 19).replace("T", " ");
  files["run_info.json"] = JSON.stringify(info, null, 2);
  Object.assign(files, referenceFiles(ref));
  return { files, rep: report(files, log), gene };
}
