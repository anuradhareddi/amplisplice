import * as C from "./core.js";

const $ = (id) => document.getElementById(id);
const state = { bams: [], layout: null, runInfo: null, ref: null };
export const hooks = { onZip: null };
export function resetExplorer() {
  state.bams = []; state.layout = null; state.runInfo = null; state.ref = null;
  $("loaded").textContent = "Nothing loaded yet.";
  $("scanOut").textContent = "Run an analysis or load a results ZIP to see the exon structures in your reads.";
  $("scanOut").className = "muted";
  for (const id of ["pullOut", "alleleOut"]) $(id).innerHTML = "";
  for (const id of ["isoforms", "pullVariant", "keepAlleles", "alleleVariant"]) $(id).value = "";
  $("files").value = "";
  $("alleleReads").innerHTML = '<option value="">all reads</option>';
}
$("ver").textContent = "v" + C.VERSION;

const safe = (s) => s.replace(/[^A-Za-z0-9_.-]+/g, "_");
const nextFrame = () => new Promise((r) => setTimeout(r, 20));
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function svgToPng(svg, scale = 3) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = img.width * scale; c.height = img.height * scale;
      const ctx = c.getContext("2d"); ctx.scale(scale, scale); ctx.drawImage(img, 0, 0);
      c.toBlob(resolve, "image/png");
    };
    img.onerror = reject;
    img.src = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svg)));
  });
}
function plotBlock(container, svg, base) {
  const div = document.createElement("div");
  div.innerHTML = `<div class="plot">${svg}</div>`;
  const dl = document.createElement("div"); dl.className = "dl";
  const b1 = document.createElement("button"); b1.textContent = "SVG";
  b1.onclick = () => download(new Blob([svg], { type: "image/svg+xml" }), base + ".svg");
  const b2 = document.createElement("button"); b2.textContent = "PNG";
  b2.onclick = async () => download(await svgToPng(svg), base + ".png");
  dl.append(b1, b2); div.append(dl); container.append(div);
}
function table(rows, cols) {
  if (!rows.length) return "<p class='muted'>No rows.</p>";
  cols = cols || Object.keys(rows[0]);
  return `<table><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr>${rows
    .map((r) => `<tr>${cols.map((c) => `<td>${r[c] ?? ""}</td>`).join("")}</tr>`).join("")}</table>`;
}
function fail(el, e) { el.innerHTML = `<p class="error">${e.message || e}</p>`; console.error(e); }

export async function loadFiles(fileList, opts = {}) {
  const out = $("loaded");
  out.textContent = "Reading files...";
  try {
    const bamSrc = [], tsvSrc = [];
    for (const f of fileList) {
      const n = f.name.toLowerCase();
      if (n.endsWith(".zip")) {
        const zu8 = new Uint8Array(await f.arrayBuffer());
        const entries = await C.readZip(zu8);
        if (hooks.onZip && !opts.fromRun) await hooks.onZip(entries, f.name);
        state.bams = []; state.layout = null;
        const clean = entries.filter((e) => /\.3_trimmed_clean\.bam$/i.test(e.name));
        const bams = clean.length ? clean : entries.filter((e) => /\.bam$/i.test(e.name));
        bams.forEach((e) => bamSrc.push({ name: e.name, get: () => e.data() }));
        entries.filter((e) => /_exon_variants\.tsv$/i.test(e.name)).forEach((e) => tsvSrc.push({ name: e.name, get: () => e.data() }));
        state.ref = null;
        const rfa = entries.find((e) => /reference\/reference\.fa$/.test(e.name)), rjs = entries.find((e) => /reference\/reference\.json$/.test(e.name));
        if (rfa && rjs) {
          const offs = JSON.parse(new TextDecoder().decode(await rjs.data())), seqs = {};
          let name = null, buf = [];
          const flush = () => { if (name !== null) seqs[name] = { seq: buf.join("").toUpperCase(), offset: offs[name] || 0 }; };
          for (const line of new TextDecoder().decode(await rfa.data()).split(/\r?\n/)) {
            if (line.startsWith(">")) { flush(); name = line.slice(1).trim().split(/\s+/)[0]; buf = []; } else buf.push(line.trim());
          }
          flush();
          state.ref = { seqs };
        }
        const ri = entries.find((e) => /run_info\.json$/.test(e.name));
        if (ri) state.runInfo = JSON.parse(new TextDecoder().decode(await ri.data()));
      } else if (n.endsWith(".bam")) bamSrc.push({ name: f.name, get: async () => new Uint8Array(await f.arrayBuffer()) });
      else if (n.endsWith(".tsv")) tsvSrc.push({ name: f.name, get: async () => new Uint8Array(await f.arrayBuffer()) });
    }
    if (tsvSrc.length) state.layout = C.parseExonTable(new TextDecoder().decode(await tsvSrc[0].get()));
    for (const s of bamSrc) {
      const sample = C.sampleNameFromFile(s.name);
      out.textContent = `Decompressing ${sample}...`;
      await nextFrame();
      const u = await C.bgzfDecompress(await s.get());
      state.bams = state.bams.filter((b) => b.sample !== sample);
      state.bams.push({ sample, bam: C.parseBam(u) });
    }
    order();
    const order0 = state.layout ? state.layout.order.join(", ") : "-";
    out.innerHTML = `<b>${state.bams.length}</b> sample(s): ${state.bams.map((b) => b.sample).join(", ")}<br>` +
      (state.layout ? `Exon table: ${state.layout.rows.length} exon labels on ${state.layout.chrom} (${state.layout.strand} strand); reference exons: ${order0}`
        : "<span class='error'>No exon table yet (*_exon_variants.tsv). Load it too.</span>");
    await showStructures();
  } catch (e) { fail(out, e); }
}
function order() {
  const wanted = state.runInfo?.samples || [];
  state.bams.sort((a, b) => {
    const ia = wanted.indexOf(a.sample), ib = wanted.indexOf(b.sample);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.sample.localeCompare(b.sample);
  });
}
const drop = $("drop");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); loadFiles([...e.dataTransfer.files]); });
$("files").addEventListener("change", (e) => loadFiles([...e.target.files]));
function ready() {
  if (!state.bams.length) throw new Error("Load the BAM files first.");
  if (!state.layout) throw new Error("Load the exon table (*_exon_variants.tsv) first.");
}

export function showTab(name) {
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x.dataset.tab === name));
  document.querySelectorAll(".tabpage").forEach((p) => p.classList.toggle("hidden", p.id !== "tab-" + name));
  $("resultsCard").classList.toggle("hidden", name === "run");
  if (name === "allele") refreshIsoformChoices();
}
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
document.querySelectorAll("[data-goto]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); showTab(a.dataset.goto); }));
function refreshIsoformChoices() {
  const sel = $("alleleReads"), cur = sel.value;
  sel.innerHTML = `<option value="">all reads</option>`;
  try {
    if (state.layout) for (const iso of C.parseIsoforms($("isoforms").value, state.layout))
      sel.innerHTML += `<option value="${iso.name}">${iso.name} (${iso.tokens.join("-")})</option>`;
  } catch {}
  sel.value = cur;
}

const splitRetained = (t) => t.split(/\+(?![^()]*\))/);
const baseOf = (t) => t.replace(/\*$/, "").split("(")[0];
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function mapColumns(structures, targetWidth = 620) {
  const L = state.layout;
  const rowOf = Object.fromEntries(L.rows.map((r) => [r.label, r]));
  const bases = [];
  for (const s of structures) for (const tok of C.splitStruct(s)) for (const p of splitRetained(tok)) {
    const b = baseOf(p);
    if (!bases.includes(b)) bases.push(b);
  }
  const pos = (b) => (rowOf[b] ? rowOf[b].start : 0);
  bases.sort((x, y) => (L.strand === "-" ? pos(y) - pos(x) : pos(x) - pos(y)));
  const len = Object.fromEntries(bases.map((b) => [b, L.len[b] || 80]));
  const raw = Object.fromEntries(bases.map((b) => [b, Math.min(Math.max(len[b], 70), 300)]));
  const gap = 10;
  const sum = bases.reduce((s, b) => s + raw[b], 0) || 1;
  const k = Math.max(0.12, (targetWidth - gap * bases.length) / sum);
  const x0 = {}, w = {};
  let x = 0;
  for (const b of bases) { w[b] = Math.max(16, raw[b] * k); x0[b] = x; x += w[b] + gap; }
  const refSet = new Set(L.refRows.map((r) => r.label));
  return { bases, x0, w, len, total: Math.max(1, x - gap), refSet, rowOf, rotate: bases.some((b) => w[b] < 34) };
}

function mapHeader(cols) {
  const h = cols.rotate ? 74 : 30;
  const parts = cols.bases.map((b) => {
    const cx = cols.x0[b] + cols.w[b] / 2;
    const name = (cols.refSet.has(b) && /^\d/.test(b) ? "E" : "") + b;
    return cols.rotate
      ? `<text transform="translate(${cx + 3} ${h - 4}) rotate(-90)" font-size="10">${esc(name)} <tspan fill="#777" font-size="9">(${cols.len[b]} bp)</tspan></text>`
      : `<text x="${cx}" y="12" font-size="10.5" text-anchor="middle">${esc(name)}</text>` +
        `<text x="${cx}" y="25" font-size="9" fill="#777" text-anchor="middle">${cols.len[b]} bp</text>`;
  });
  return `<svg width="${cols.total}" height="${h}" style="display:block">${parts.join("")}</svg>`;
}

function miniMap(tokens, cols) {
  const H = 22, bg = [], line = [], boxes = [];
  for (const b of cols.bases) bg.push(`<rect x="${cols.x0[b]}" y="0" width="${cols.w[b]}" height="${H}" fill="#ececec"/>`);
  let lo = Infinity, hi = -Infinity;
  for (const tok of tokens) {
    const t = tok.replace(/\*$/, "");
    const parts = splitRetained(t).map(baseOf).filter((b) => b in cols.x0);
    if (!parts.length) continue;
    const xs = parts.map((b) => cols.x0[b]), xe = parts.map((b) => cols.x0[b] + cols.w[b]);
    let a = Math.min(...xs), z = Math.max(...xe);
    if (parts.length === 1 && t !== parts[0] && cols.rowOf[t] && cols.len[parts[0]]) {
      z = a + cols.w[parts[0]] * Math.min(1, (cols.rowOf[t].end - cols.rowOf[t].start + 1) / cols.len[parts[0]]);
    }
    lo = Math.min(lo, a); hi = Math.max(hi, z);
    const ref = cols.refSet.has(t);
    const fits = z - a >= 7 * t.length + 4;
    boxes.push(`<g><title>${esc(tok)}</title><rect x="${a}" y="4" width="${Math.max(2, z - a)}" height="14" rx="2" fill="${ref ? "#2e6fb5" : "#c8424b"}"/>` +
      (fits ? `<text x="${(a + z) / 2}" y="14.5" font-size="9.5" fill="white" text-anchor="middle">${esc(t)}</text>` : "") + `</g>`);
  }
  if (lo < hi) line.push(`<line x1="${lo}" x2="${hi}" y1="11" y2="11" stroke="#888" stroke-width="1"/>`);
  return `<svg width="${cols.total}" height="${H}" style="display:block">${bg.join("")}${line.join("")}${boxes.join("")}</svg>`;
}

async function showStructures() {
  const out = $("scanOut");
  try {
    if (!state.bams.length || !state.layout) return;
    out.innerHTML = "<p class='status'>Reading exon structures...</p>"; await nextFrame();
    const rows = C.scanStructures(state.bams, state.layout, 40).filter((r) => !/^unassigned$|\?/.test(r.structure));
    const samples = state.bams.map((b) => b.sample);
    out.classList.remove("muted");
    const cols = mapColumns(rows.map((r) => r.structure));
    out.innerHTML = `<p class="muted">Exon structures in your reads. Each column is one exon; blue = reference exon,
      red = changed or new exon. Hover over a box to see its full label.</p><div class="mapwrap">` +
      `<table class="maps"><tr><th>${mapHeader(cols)}</th><th>structure</th>${samples.map((s) => `<th>${esc(s)}</th>`).join("")}<th></th></tr>` +
      rows.map((r, i) => `<tr><td>${miniMap(C.splitStruct(r.structure), cols)}</td><td class="sname">${esc(r.structure)}</td>` +
        `${samples.map((s) => `<td>${r.perSample[s] || 0}</td>`).join("")}` +
        `<td><button data-i="${i}">Add</button></td></tr>`).join("") + "</table></div>";
    out.querySelectorAll("button[data-i]").forEach((b) => b.onclick = () => {
      const ta = $("isoforms"), s = rows[+b.dataset.i].structure;
      if (!ta.value.split("\n").some((l) => l.trim().endsWith(s))) ta.value = (ta.value.trim() ? ta.value.trim() + "\n" : "") + s;
      b.textContent = "Added"; b.disabled = true;
    });
  } catch (e) { fail(out, e); }
}

$("pull").onclick = async () => {
  const out = $("pullOut");
  try {
    ready();
    const isos = C.parseIsoforms($("isoforms").value, state.layout);
    if (!isos.length) throw new Error("Enter at least one isoform.");
    const variant = C.parseVariant($("pullVariant").value);
    const keepAlleles = $("keepAlleles").value.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
    out.innerHTML = "<p class='status'>Pulling reads...</p>"; await nextFrame();
    const opt = { mode: $("mode").value, allowShifted: $("shifted").checked, variant, keepAlleles,
      minBq: +$("minBq").value, window: +$("window").value, lenTol: +$("lenTol").value, method: $("alleleMethod").value, ref: state.ref };
    const res = C.pullReads(state.bams, state.layout, isos, opt);
    const samples = state.bams.map((b) => b.sample);
    out.innerHTML = "";
    if (variant) if ($("alleleMethod").value === "seq" && !state.ref) out.insertAdjacentHTML("afterbegin", "<p class='muted'>These results were made before AmpliSplice saved its reference, so alleles were called from the single aligned base. Run the analysis again to use the local-sequence method.</p>");

    const isoCounts = {};
    for (const r of res.summary) (isoCounts[r.isoform] ||= {})[r.sample] = r.isoform_reads;
    isoCounts["Other structures"] = res.counts["Other structures"];
    const cats1 = [...isos.map((i) => i.name), "Other structures"];
    const diagrams = Object.fromEntries(isos.map((i) => [i.name, i.tokens]));
    const svgs = [];
    const svg1 = C.stackedBarSvg({ title: "Isoform usage", samples, cats: cats1, counts: isoCounts, diagrams, layout: state.layout,
      ylab: "% of reads", note: "Percent of all primary reads in each sample." });
    out.insertAdjacentHTML("beforeend", "<h3>Isoform usage</h3>");
    plotBlock(out, svg1, "isoform_usage"); svgs.push(["isoform_usage.svg", svg1]);
    if (variant) {
      for (const iso of isos) {
        const counts = {}, cats = new Set();
        for (const r of res.alleleTable) if (r.isoform === iso.name && r.allele !== "not covered" && r.allele !== "low quality") {
          (counts[r.allele] ||= {})[r.sample] = r.reads; cats.add(r.allele);
        }
        if (!cats.size) continue;
        const svg = C.stackedBarSvg({ title: `Allele usage at ${variant.text} in ${iso.name}`, samples, cats: [...cats].sort(), counts,
          ylab: "% of covering reads", note: "Percent of the isoform's reads that cover the position." });
        out.insertAdjacentHTML("beforeend", `<h3>Alleles in ${iso.name}</h3>`);
        plotBlock(out, svg, "alleles_" + safe(iso.name)); svgs.push([`alleles_${safe(iso.name)}.svg`, svg]);
      }
    }
    out.insertAdjacentHTML("beforeend", "<h3>Summary</h3>" + table(res.summary));
    if (variant) out.insertAdjacentHTML("beforeend", "<h3>Allele counts</h3>" + table(res.alleleTable));
    const btn = document.createElement("button"); btn.className = "primary";
    btn.textContent = "Download all (pulled BAM + BAI + read names, tables, plots) as ZIP";
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = "Writing BAM files...";
      try {
        const files = [];
        const enc = new TextEncoder();
        for (const [key, bySample] of Object.entries(res.recs)) {
          for (const [sample, recs] of Object.entries(bySample)) {
            const src = state.bams.find((b) => b.sample === sample).bam;
            const { bam, bai } = await C.writeBam(src, recs);
            const base = `pulled/${safe(key)}/${sample}.${safe(key)}`;
            files.push({ name: base + ".bam", data: new Uint8Array(await bam.arrayBuffer()) });
            files.push({ name: base + ".bam.bai", data: new Uint8Array(await bai.arrayBuffer()) });
            files.push({ name: base + ".read_names.txt", data: enc.encode(recs.map((r) => r.name()).join("\n") + "\n") });
          }
        }
        files.push({ name: "pull_summary.tsv", data: enc.encode(C.toTsv(res.summary)) });
        if (variant) files.push({ name: "variant_allele_counts.tsv", data: enc.encode(C.toTsv(res.alleleTable)) });
        for (const [n, s] of svgs) files.push({ name: "plots/" + n, data: enc.encode(s) });
        files.push({ name: "filters.txt", data: enc.encode(
          `AmpliSplice Explorer v${C.VERSION}\nisoforms:\n${isos.map((i) => `  ${i.name}: ${i.tokens.join("-")}`).join("\n")}\n` +
          `mode: ${opt.mode}\nallow shifted ends: ${opt.allowShifted}\nvariant: ${variant ? variant.text : "none"}\n` +
          `keep alleles: ${keepAlleles.join(",") || "all"}\nallele calling: ${opt.ref && opt.method !== "base" ? "local sequence" : "single aligned base"}\nmin base quality: ${opt.minBq}\nindel window: ${opt.window}\nindel length tolerance: ${opt.lenTol}\n`) });
        download(C.writeZip(files), "AmpliSplice_Explorer_pulled.zip");
      } catch (e) { alert(e.message); }
      btn.disabled = false; btn.textContent = "Download all (pulled BAM + BAI + read names, tables, plots) as ZIP";
    };
    out.append(btn);
  } catch (e) { fail(out, e); }
};

$("allele").onclick = async () => {
  const out = $("alleleOut");
  try {
    ready();
    const variant = C.parseVariant($("alleleVariant").value);
    if (!variant) throw new Error("Enter a variant position.");
    const isoName = $("alleleReads").value;
    const iso = isoName ? C.parseIsoforms($("isoforms").value, state.layout).find((i) => i.name === isoName) : null;
    out.innerHTML = "<p class='status'>Counting...</p>"; await nextFrame();
    const opt = { isoform: iso, mode: $("mode").value, allowShifted: $("shifted").checked,
      minBq: +$("minBq").value, window: +$("window").value, lenTol: +$("lenTol").value, method: $("alleleMethod").value, ref: state.ref };
    const res = C.alleleUsage(state.bams, state.layout, variant, opt);
    const samples = state.bams.map((b) => b.sample);
    out.innerHTML = "";
    if ($("alleleMethod").value === "seq" && !state.ref) out.insertAdjacentHTML("afterbegin", "<p class='muted'>These results were made before AmpliSplice saved its reference, so alleles were called from the single aligned base. Run the analysis again to use the local-sequence method.</p>");

    const title = `Allele usage at ${variant.text}${iso ? ` (${iso.name} reads)` : ""}`;
    const svg = C.stackedBarSvg({ title, samples, cats: res.cats, counts: res.counts, ylab: "% of covering reads",
      note: "Percent of reads covering the position; reads not covering it are excluded." });
    plotBlock(out, svg, "allele_usage_" + safe(variant.text));
    out.insertAdjacentHTML("beforeend", table(res.rows));
    const b = document.createElement("button"); b.textContent = "Table (TSV)";
    b.onclick = () => download(new Blob([C.toTsv(res.rows)], { type: "text/tab-separated-values" }), "allele_usage_" + safe(variant.text) + ".tsv");
    out.append(b);
  } catch (e) { fail(out, e); }
};
