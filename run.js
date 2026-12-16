import { writeZip } from "./core.js";
import { loadFiles, hooks, resetExplorer } from "./app.js";
import { DEFAULTS } from "./mapcore.js";
import { collectSamples, customReference, runMap, refilterFiles } from "./pipeline.js";
import { ensemblReference } from "./ensembl.js";
import { usagePlotSvg, svgToPng, canvasMeasure } from "./plot.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
let fqFiles = [];
let current = null;
let busy = false;
let stopRequested = false;
let activePool = null;
const STOPPED = "Stopped by user";
const checkStop = () => { if (stopRequested) throw new Error(STOPPED); };

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function stamp() { return new Date().toTimeString().slice(0, 8); }
function logTo(pre) { return (m) => { pre.textContent += `[${stamp()}] ${m}\n`; }; }

function showFq() {
  $("fqList").innerHTML = fqFiles.length
    ? fqFiles.map((f) => `${esc(f.name)} <span class="muted">(${(f.size / 1e6).toFixed(1)} MB)</span>`).join("<br>") + ` <button id="fqClear" class="link">clear</button>`
    : "";
  if (fqFiles.length) $("fqClear").onclick = () => { fqFiles = []; showFq(); };
}
const addFq = (list) => { for (const f of list) if (!fqFiles.some((x) => x.name === f.name && x.size === f.size)) fqFiles.push(f); showFq(); };
$("fqFiles").addEventListener("change", (e) => { addFq([...e.target.files]); e.target.value = ""; });
const fqDrop = $("fqDrop");
fqDrop.addEventListener("dragover", (e) => { e.preventDefault(); fqDrop.classList.add("over"); });
fqDrop.addEventListener("dragleave", () => fqDrop.classList.remove("over"));
fqDrop.addEventListener("drop", (e) => { e.preventDefault(); fqDrop.classList.remove("over"); addFq([...e.dataTransfer.files]); });
document.querySelectorAll("input[name=refmode]").forEach((r) => r.addEventListener("change", () => {
  const custom = document.querySelector("input[name=refmode]:checked").value === "custom";
  $("refGene").classList.toggle("hidden", custom); $("refCustom").classList.toggle("hidden", !custom);
}));

class Pool {
  constructor(n, log) {
    this.workers = Array.from({ length: n }, () => ({ w: new Worker("worker.js", { type: "module" }), chain: Promise.resolve() }));
    this.owner = new Map(); this.next = 0; this.seq = 0; this.log = log;
    this.pending = new Set(); this.stopped = false;
  }
  stop() {
    this.stopped = true;
    for (const W of this.workers) W.w.terminate();
    for (const bad of this.pending) bad(new Error(STOPPED));
    this.pending.clear();
  }
  call(slot, msg, transfer = []) {
    const W = this.workers[slot];
    const p = W.chain.then(() => new Promise((ok0, bad0) => {
      if (this.stopped) { bad0(new Error(STOPPED)); return; }
      const done = () => this.pending.delete(bad0);
      const ok = (v) => { done(); ok0(v); }, bad = (e) => { done(); bad0(e); };
      this.pending.add(bad0);
      const id = ++this.seq;
      const h = (e) => {
        if (e.data.id !== id) return;
        if (e.data.log) { this.log(e.data.log); return; }
        W.w.removeEventListener("message", h);
        if (e.data.error) bad(new Error(e.data.error)); else ok(e.data.result);
      };
      W.w.addEventListener("message", h);
      W.w.onerror = (e) => bad(new Error(e.message || "The analysis worker stopped (the browser may have run out of memory)."));
      Promise.resolve(typeof msg === "function" ? msg() : msg).then((m) => W.w.postMessage({ id, ...m }, m.transfer || transfer)).catch(bad);
    }));
    W.chain = p.catch(() => {});
    return p;
  }
  phase1(sample, job) {
    const slot = this.next++ % this.workers.length;
    this.owner.set(sample, slot);
    return this.call(slot, async () => {
      const files = [];
      for (const e of job.files) {
        const d = await e.get();
        files.push({ name: e.name, data: d.byteOffset || d.byteLength !== d.buffer.byteLength ? d.slice() : d });
      }
      return { type: "phase1", job: { ...job, files }, transfer: files.map((f) => f.data.buffer) };
    });
  }
  phase2(sample, ids, list) { return this.call(this.owner.get(sample), { type: "phase2", sample, ids, list }); }
  close() { for (const W of this.workers) W.w.terminate(); }
}

function settings() {
  const num = (id) => Number($(id).value);
  const mode = document.querySelector("input[name=refmode]:checked").value;
  return { ...DEFAULTS, ref_mode: mode, gene_id: mode === "gene" ? $("geneId").value.trim() : "",
    custom_fasta: mode === "custom" && $("customFasta").files[0] ? $("customFasta").files[0].name : "",
    custom_annotation: mode === "custom" && $("customAnn").files[0] ? $("customAnn").files[0].name : "",
    transcript_id: $("transcriptId").value.trim(), fwd_primer: $("fwd").value.trim().toUpperCase(), rev_primer: $("rev").value.trim().toUpperCase(),
    primer_error: num("primerErr"), trim_primers: $("trim").checked, min_mean_q: num("minQ"), max_soft_clip: num("maxClip"),
    splice_tolerance: num("spliceTol"), min_reads: num("minReads"), min_pct: num("minPct"), min_samples: num("minSamples"),
    sample_order: $("sampleOrder").value.trim() };
}

async function finishOutputs(files, rep, gene, plotEl, dlEl) {
  const svg = usagePlotSvg(rep.plot, canvasMeasure());
  files[`02_isoform_usage/${gene}_usage.svg`] = svg;
  let png = null;
  try { png = await svgToPng(svg); files[`02_isoform_usage/${gene}_usage.png`] = png; } catch {}
  plotEl.innerHTML = `<div class="plot">${svg}</div>`;
  const entries = [];
  const enc = new TextEncoder();
  for (const k of Object.keys(files).sort()) {
    const v = files[k];
    entries.push({ name: k, data: v instanceof Blob ? new Uint8Array(await v.arrayBuffer()) : typeof v === "string" ? enc.encode(v) : v });
  }
  const zip = writeZip(entries);
  const zname = `${gene}_AmpliSplice_results.zip`;
  dlEl.innerHTML = "";
  const mk = (label, fn, cls = "") => { const b = document.createElement("button"); b.textContent = label; b.className = cls; b.onclick = fn; dlEl.append(b); };
  mk("Download results ZIP", () => download(zip, zname), "primary");
  mk("Plot SVG", () => download(new Blob([svg], { type: "image/svg+xml" }), `${gene}_usage.svg`));
  if (png) mk("Plot PNG", () => download(png, `${gene}_usage.png`));
  return { zip, zname };
}

$("runBtn").onclick = async () => {
  if (busy) return;
  const status = $("runStatus"), prog = $("runProg"), pre = $("runLog");
  const log = logTo(pre);
  pre.textContent = ""; $("runPlot").innerHTML = ""; $("runDl").innerHTML = ""; $("runNext").classList.add("hidden");
  const st = settings();
  let pool = null;
  busy = true; stopRequested = false;
  $("runBtn").disabled = true; $("clearBtn").disabled = true; $("stopBtn").disabled = false;
  const t0 = Date.now();
  let lastMsg = "";
  const setStatus = (m) => { lastMsg = m; status.className = "status"; status.innerHTML = `<b>Working:</b> ${esc(m)} <span class="muted">(${Math.round((Date.now() - t0) / 1000)} s)</span>`; };
  try {
    if (!fqFiles.length) throw new Error("Add the FASTQ files first.");
    if (!st.fwd_primer || !st.rev_primer) throw new Error("Enter both primer sequences (5'->3').");
    if (/[^ACGTRYSWKMBDHVN]/.test(st.fwd_primer + st.rev_primer)) throw new Error("Primers may only contain DNA letters (A, C, G, T and IUPAC codes).");
    setStatus("reading files");
    const samples = await collectSamples(fqFiles);
    checkStop();
    if (!samples.size) throw new Error("No FASTQ files found (.fastq/.fq, optionally .gz, or a ZIP of them).");
    let ref;
    if (st.ref_mode === "custom") {
      const fa = $("customFasta").files[0], ann = $("customAnn").files[0];
      if (!fa || !ann) throw new Error("Custom reference needs a FASTA file and a GTF or BED file.");
      ref = customReference(await fa.text(), await ann.text(), ann.name, st);
    } else {
      setStatus("getting the gene from Ensembl");
      ref = await ensemblReference(st.gene_id, st, log);
    }
    checkStop();
    const n = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1, samples.size));
    log(`Using ${n} parallel worker(s)`);
    pool = new Pool(n, (m) => { log(m); setStatus(m); });
    activePool = pool;
    prog.classList.remove("hidden"); prog.value = 0;
    const timer = setInterval(() => setStatus(lastMsg), 1000);
    let res;
    try {
      res = await runMap({ samples, st, ref, exec: pool, log: (m) => { log(m); setStatus(m); }, progress: (d, t) => { prog.max = t; prog.value = d; } });
    } finally { clearInterval(timer); }
    checkStop();
    setStatus("making the plot and results ZIP");
    const out = await finishOutputs(res.files, res.rep, res.gene, $("runPlot"), $("runDl"));
    current = { files: res.files, gene: res.gene };
    await loadFiles([new File([out.zip], out.zname)], { fromRun: true });
    syncRefilter();
    const secs = Math.round((Date.now() - t0) / 1000);
    log(`Done in ${secs} s.`);
    status.className = "status"; status.innerHTML = `<b>Finished</b> in ${secs} s.`;
    $("runNext").classList.remove("hidden");
  } catch (e) {
    if (stopRequested) {
      log("Stopped.");
      status.className = "status"; status.innerHTML = "<b>Stopped.</b> Nothing was saved. Change the files or settings and click Run again, or Clear to start over.";
      $("runPlot").innerHTML = ""; $("runDl").innerHTML = "";
    } else {
      console.error(e);
      log("ERROR: " + e.message);
      status.className = "status error"; status.innerHTML = `<b>ERROR:</b> ${esc(e.message)}`;
    }
  } finally {
    if (pool) pool.close();
    activePool = null;
    prog.classList.add("hidden");
    busy = false; stopRequested = false;
    $("runBtn").disabled = false; $("clearBtn").disabled = false; $("stopBtn").disabled = true;
  }
};

function syncRefilter() {
  if (!current) return;
  try {
    const st = JSON.parse(current.files["run_info.json"]).settings;
    $("rfMinReads").value = st.min_reads; $("rfMinPct").value = st.min_pct; $("rfMinSamples").value = st.min_samples;
    $("rfStatus").textContent = "";
  } catch {}
}

hooks.onZip = async (entries, name) => {
  const files = {};
  const dec = new TextDecoder();
  for (const e of entries) {
    if (/\.(tsv|json|fa|txt|svg)$/i.test(e.name)) files[e.name] = dec.decode(await e.data());
    else files[e.name] = new Blob([await e.data()]);
  }
  if (!files["run_info.json"]) return;
  const gene = JSON.parse(files["run_info.json"]).gene;
  current = { files, gene };
  syncRefilter();
};

$("rfBtn").onclick = async () => {
  const status = $("rfStatus");
  try {
    if (!current) throw new Error("Run an analysis or load a results ZIP first.");
    status.className = "status"; status.textContent = "Working...";
    const files = { ...current.files };
    for (const k of Object.keys(files)) if (/_usage\.(png|pdf|svg)$/.test(k)) delete files[k];
    const msgs = [];
    const { rep, gene } = refilterFiles(files, { min_reads: $("rfMinReads").value, min_pct: $("rfMinPct").value, min_samples: $("rfMinSamples").value,
      sample_order: $("rfOrder").value.trim() }, (m) => msgs.push(m));
    await finishOutputs(files, rep, gene, $("rfPlot"), $("rfDl"));
    current = { files, gene };
    status.innerHTML = `<b>Done.</b> ${esc(msgs.join(" "))}`;
  } catch (e) {
    status.className = "status error"; status.innerHTML = `<b>ERROR:</b> ${esc(e.message)}`;
  }
};


$("stopBtn").onclick = () => {
  if (!busy || stopRequested) return;
  stopRequested = true;
  $("stopBtn").disabled = true;
  $("runStatus").innerHTML = "<b>Stopping...</b>";
  if (activePool) activePool.stop();
};

$("clearBtn").onclick = () => {
  if (busy) return;
  if ((fqFiles.length || current) && !confirm("Clear the files, primers and results? Settings are kept.")) return;
  fqFiles = []; showFq();
  for (const id of ["geneId", "fwd", "rev"]) $(id).value = "";
  for (const id of ["customFasta", "customAnn", "fqFiles"]) $(id).value = "";
  $("runStatus").className = "status muted"; $("runStatus").textContent = "Ready.";
  for (const id of ["runPlot", "runDl", "rfPlot", "rfDl"]) $(id).innerHTML = "";
  $("runLog").textContent = ""; $("rfStatus").textContent = "";
  $("runNext").classList.add("hidden");
  current = null;
  resetExplorer();
};
