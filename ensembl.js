import { finishReference } from "./pipeline.js";

const REST = "https://rest.ensembl.org";
const cache = new Map();

async function getJson(url, what) {
  let r;
  try { r = await fetch(url, { headers: { "Content-Type": "application/json" } }); }
  catch (e) { throw new Error(`Could not reach Ensembl to get the ${what}. Check your internet connection, or use 'Custom reference' with your own FASTA + GTF.`); }
  if (r.status === 400 || r.status === 404) throw new Error(`Ensembl could not find that gene. Use an Ensembl gene ID (e.g. ENSG00000072501) or a human gene symbol (e.g. SMC1A).`);
  if (!r.ok) throw new Error(`Ensembl returned an error (${r.status}) for the ${what}. Try again in a minute, or use 'Custom reference'.`);
  return r.json();
}

export async function ensemblReference(query, st, log = () => {}) {
  const q = query.trim();
  if (!q) throw new Error("Enter an Ensembl gene ID (e.g. ENSG00000072501) or gene symbol, or use a custom reference.");
  const key = q.toUpperCase();
  if (!cache.has(key)) {
    log(`Looking up ${q} in Ensembl`);
    const path = /^ENSG\d+/i.test(q) ? `lookup/id/${q.split(".")[0]}` : `lookup/symbol/homo_sapiens/${encodeURIComponent(q)}`;
    const gene = await getJson(`${REST}/${path}?expand=1;mane=1;content-type=application/json`, "gene annotation");
    if (!gene.Transcript || !gene.Transcript.length) throw new Error(`${q}: Ensembl returned no transcripts.`);
    const chrom = gene.seq_region_name === "MT" ? "chrM" : `chr${gene.seq_region_name}`;
    const start = Math.max(1, gene.start - 1000), end = gene.end + 1000;
    log(`Downloading ${chrom}:${start}-${end} (${((end - start + 1) / 1000).toFixed(0)} kb) from Ensembl`);
    let seq;
    try {
      const r = await fetch(`${REST}/sequence/region/human/${gene.seq_region_name}:${start}..${end}:1?content-type=text/plain`);
      if (!r.ok) throw new Error(String(r.status));
      seq = (await r.text()).trim().toUpperCase();
    } catch (e) { throw new Error(`Could not download the ${q} region sequence from Ensembl (${e.message}). Try again, or use 'Custom reference'.`); }
    if (seq.length !== end - start + 1) throw new Error(`Ensembl returned ${seq.length} bp instead of ${end - start + 1} bp for the ${q} region. Try again.`);
    let chromLen = end, release = "";
    try { chromLen = (await getJson(`${REST}/info/assembly/homo_sapiens/${gene.seq_region_name}?content-type=application/json`, "chromosome length")).length || end; } catch {}
    try { release = (await getJson(`${REST}/info/data?content-type=application/json`, "release")).releases[0]; } catch {}
    cache.set(key, { gene, chrom, start, end, seq, chromLen, release });
  }
  const { gene, chrom, start, end, seq, chromLen, release } = cache.get(key);
  const strand = gene.strand === -1 ? "-" : "+";
  const tx = new Map();
  for (const t of gene.Transcript) {
    const tags = new Set();
    if (t.is_canonical) tags.add("Ensembl_canonical");
    if ((t.MANE || []).some((m) => /MANE_Select/i.test(m.type || ""))) tags.add("MANE_Select");
    const tid = t.version ? `${t.id}.${t.version}` : t.id;
    tx.set(tid, { tid, name: t.display_name || tid, chrom, strand, tags, gene_id: gene.id, gene_name: gene.display_name || gene.id,
      exons: (t.Exon || []).map((e) => [e.start, e.end, ""]).sort((a, b) => a[0] - b[0] || a[1] - b[1]) });
  }
  const fasta = new TextEncoder().encode(`>${chrom}\n${seq}\n`);
  return finishReference({ tx, fasta, seqs: { [chrom]: { seq, offset: start - 1 } }, refs: [{ name: chrom, len: chromLen }],
    source: `Ensembl${release ? " " + release : ""} ${gene.assembly_name || "GRCh38"} ${chrom}:${start}-${end}` }, st);
}
