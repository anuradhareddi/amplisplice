# AmpliSplice

Identify splice products in ONT-sequenced RT-PCR amplicons and report the proportion of reads supporting each product,
providing a sequence-resolved view of what appears on a gel.

AmpliSplice is a web page. The whole analysis (read filtering, primer matching, alignment with minimap2, exon labelling,
plots and BAM files) runs inside the user's browser. Nothing is installed and the sequencing files are not uploaded
to any server.

## Tabs

- **Run**: FASTQ files + reference + primers, giving the usage plot, tables, BAM files and a results ZIP.
- **Re-filter**: change the read thresholds without aligning again.
- **Pull reads**: write BAM files with only the reads of chosen exon structures, optionally split by allele.
- **Allele usage**: percentage of reads carrying each allele at one position, per sample.

## Try it on your own computer

Browsers do not run the analysis when `index.html` is opened directly from a folder, so start a small local web server
in this folder:

```
python3 -m http.server 8000
```

Then open http://localhost:8000 in Chrome, Edge or Firefox. Stop the server with `Ctrl+C`.

## Put it online for free

**GitHub Pages**
1. Create a public repository (for example `amplisplice`) and upload all files in this folder to it, keeping
   `.nojekyll` and the `wasm-src` and `licenses` folders.
2. In the repository: **Settings → Pages → Build and deployment → Source: Deploy from a branch**, branch `main`,
   folder `/ (root)`, **Save**.
3. After a minute or two the page is at `https://<account>.github.io/amplisplice/`.

**Hugging Face Static Space** (static Spaces are free)
1. Create a new Space and choose **Static** as the SDK.
2. Upload all files in this folder except `README.md` (the Space keeps its own README with its settings).

## Components

| Step | How it runs in the browser |
|---|---|
| Reading FASTQ (plain or gzip, also multi-part gzip) and mean-quality filter | small C program (`wasm-src/fqprep.c`) with zlib 1.3.1, compiled to WebAssembly |
| Primer matching | JavaScript (`primers.js`), following cutadapt's linked-adapter rules (`-g FWD...RC(REV)`, `--revcomp`, error rate 0.15, minimum overlap as in AmpliSplice Map) |
| Spliced alignment | minimap2 2.31 (`-ax splice -s 80 -G 200k --secondary=no`) compiled to WebAssembly, one sample per browser worker |
| Exon labelling, counts, tables, BAM/BAI writing, plots | JavaScript (`mapcore.js`, `bam.js`, `plot.js`) |
| Gene reference | Ensembl REST API (gene region, transcripts, MANE Select / Ensembl canonical tags), or a custom FASTA + GTF/BED |

Rebuild the WebAssembly files with `wasm-src/build_wasm.sh` (needs git and Python). It uses minimap2 v2.31, zlib v1.3.1
and SIMDe v0.8.2. minimap2 runs single-threaded per sample (`wasm-src/kthread_serial.c`).

## Licences

minimap2 (MIT), zlib (zlib licence) and SIMDe (MIT): see `licenses/`.
