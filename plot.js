import { splitStruct, splitRetained } from "./mapcore.js";

const PALETTE = ["#1f77b4","#aec7e8","#ff7f0e","#ffbb78","#2ca02c","#98df8a","#d62728","#ff9896","#9467bd","#c5b0d5","#8c564b","#c49c94","#e377c2","#f7b6d2","#7f7f7f","#c7c7c7","#bcbd22","#dbdb8d","#17becf","#9edae5","#393b79","#5254a3","#6b6ecf","#9c9ede","#637939","#8ca252","#b5cf6b","#cedb9c","#8c6d31","#bd9e39","#e7ba52","#e7cb94","#843c39","#ad494a","#d6616b","#e7969c","#7b4173","#a55194","#ce6dbd","#de9ed6","#3182bd","#6baed6","#9ecae1","#c6dbef","#e6550d","#fd8d3c","#fdae6b","#fdd0a2","#31a354","#74c476","#a1d99b","#c7e9c0","#756bb1","#9e9ac8","#bcbddc","#dadaeb","#636363","#969696","#bdbdbd","#d9d9d9"];
const FONT = "Arial, Helvetica, 'Liberation Sans', sans-serif";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const isDark = (hex) => {
  const v = parseInt(hex.slice(1), 16);
  return (0.299 * ((v >> 16) & 255) + 0.587 * ((v >> 8) & 255) + 0.114 * (v & 255)) / 255 < 0.55;
};
const defaultMeasure = (text, size) => text.length * size * 0.56;

export function usagePlotSvg(p, measure = defaultMeasure) {
  const { samples, structures, pct, reads, exRows, sizes, annotated, note } = p;
  const color = new Map(structures.map((s, i) => [s, s === "Other" ? "#bfbfbf" : PALETTE[i % PALETTE.length]]));
  const rows = new Map(exRows.map((r) => [r.variant, r]));
  const minus = exRows.some((r) => r.strand === "-");
  const baseOf = (t) => t.split("(")[0];
  const bases = [];
  for (const s of structures) {
    if (s === "Other") continue;
    for (const tok of splitStruct(s)) for (const part of splitRetained(tok)) { const b = baseOf(part); if (!bases.includes(b)) bases.push(b); }
  }
  const pos = (b) => (rows.has(b) ? parseInt(rows.get(b).start_1based, 10) : 0);
  bases.sort((a, b) => (minus ? pos(b) - pos(a) : pos(a) - pos(b)));
  const blen = new Map(bases.map((b) => [b, rows.has(b) ? parseInt(rows.get(b).length, 10) : 80]));
  const width = new Map(bases.map((b) => [b, Math.min(Math.max(blen.get(b), 70), 300)]));
  const gap = 14, x0 = new Map();
  let xx = 0;
  for (const b of bases) { x0.set(b, xx); xx += width.get(b) + gap; }
  const gridW = Math.max(xx - gap, 1);

  const nS = samples.length, nR = structures.length, nC = bases.length;
  const totals = samples.map((_, i) => [...reads.values()].reduce((a, v) => a + v[i], 0));
  const xl = samples.map((s, i) => `${s} (n=${totals[i]})`);
  const figW = Math.max(11, 0.42 * nS + 3, 0.32 * nC + 7) * 72;
  const rotateHeads = nC > 12, headRows = rotateHeads ? 3.6 : 1.6;
  const L = 0.125 * figW, R = 0.9 * figW;
  const barTop = 10, barH = 4.6 * 72 * 0.82, barBot = barTop + barH;
  const labH = Math.max(...xl.map((t) => measure(t, 6.5)), 20) + 14;
  const rowH = 0.34 * 72;
  const diagTop = barBot + labH + 10, diagH = rowH * (nR + 0.2 + headRows);
  const out = [];
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const grow = (a, b, c, d) => { box.x0 = Math.min(box.x0, a); box.y0 = Math.min(box.y0, b); box.x1 = Math.max(box.x1, c); box.y1 = Math.max(box.y1, d); };
  const text = (x, y, s, size, o = {}) => {
    const w = measure(String(s), size), anchor = o.anchor || "start";
    const x1 = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x;
    if (o.rotate) grow(x - size, y - (anchor === "end" ? 0 : w), x + size, y + (anchor === "end" ? w : 0));
    else grow(x1, y - size, x1 + w, y + size * 0.4);
    const tr = o.rotate ? ` transform="rotate(${o.rotate} ${x} ${y})"` : "";
    out.push(`<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" font-size="${size}" text-anchor="${anchor}"${o.fill ? ` fill="${o.fill}"` : ""}${o.weight ? ` font-weight="${o.weight}"` : ""}${tr}>${esc(s)}</text>`);
  };
  const rect = (x, y, w, h, fill, extra = "") => { grow(x, y, x + w, y + h); out.push(`<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${Math.max(0, w).toFixed(2)}" height="${Math.max(0, h).toFixed(2)}" fill="${fill}"${extra}/>`); };

  const bx = (d) => L + ((d + 0.6) / nS) * (R - L);
  const by = (v) => barBot - (v / 100) * barH;
  const bw = (0.78 / nS) * (R - L);
  const bottom = samples.map(() => 0);
  for (const s of structures) {
    const v = pct.get(s), c = color.get(s);
    samples.forEach((_, i) => {
      if (v[i] > 0) rect(bx(i) - bw / 2, by(bottom[i] + v[i]), bw, by(bottom[i]) - by(bottom[i] + v[i]), c);
      if (v[i] >= 2.5) {
        const n = reads.get(s)[i], cy = by(bottom[i] + v[i] / 2), fill = isDark(c) ? "white" : "black";
        if (v[i] >= 6) { text(bx(i), cy - 1.5, String(n), 6, { anchor: "middle", fill }); text(bx(i), cy + 5.5, `${v[i].toFixed(1)}%`, 6, { anchor: "middle", fill }); }
        else text(bx(i), cy + 2, `${v[i].toFixed(1)}%`, 6, { anchor: "middle", fill });
      }
      bottom[i] += v[i];
    });
  }
  out.push(`<line x1="${L}" y1="${barTop}" x2="${L}" y2="${barBot}" stroke="black" stroke-width="0.8"/>`);
  out.push(`<line x1="${L}" y1="${barBot}" x2="${R}" y2="${barBot}" stroke="black" stroke-width="0.8"/>`);
  for (let t = 0; t <= 100; t += 20) {
    out.push(`<line x1="${L - 3.5}" y1="${by(t)}" x2="${L}" y2="${by(t)}" stroke="black" stroke-width="0.8"/>`);
    text(L - 5.5, by(t) + 3.5, String(t), 10, { anchor: "end" });
  }
  text(L - 30, (barTop + barBot) / 2, "Percent usage", 10, { anchor: "middle", rotate: -90 });
  samples.forEach((_, i) => {
    out.push(`<line x1="${bx(i)}" y1="${barBot}" x2="${bx(i)}" y2="${barBot + 3.5}" stroke="black" stroke-width="0.8"/>`);
    text(bx(i) + 2.3, barBot + 6, xl[i], 6.5, { anchor: "end", rotate: -90 });
  });

  const dy = (y) => diagTop + ((y + headRows) / (nR + 0.2 + headRows)) * diagH;
  const gx0 = 0.3, gx1 = 0.86;
  const ax = (u) => L + u * (R - L);
  const sx = (u) => ax(gx0 + ((gx1 - gx0) * u) / gridW);
  for (const b of bases) {
    rect(sx(x0.get(b)), dy(-0.6), sx(x0.get(b) + width.get(b)) - sx(x0.get(b)), dy(nR) - dy(-0.6), "#ececec");
    const ref = rows.has(b) && rows.get(b).kind === "reference";
    const head = ref && /^\d/.test(b) ? `E${b}` : b;
    const cx = sx(x0.get(b) + width.get(b) / 2);
    if (rotateHeads) text(cx + 2.3, dy(-0.75), `${head}  (${blen.get(b)} bp)`, 6.5, { rotate: -90 });
    else { text(cx, dy(-1.25) + 2.6, head, 7.5, { anchor: "middle" }); text(cx, dy(-0.85) + 2, `${blen.get(b)} bp`, 5.5, { anchor: "middle", fill: "#737373" }); }
  }
  text(ax(gx1 + 0.012), dy(-0.9) + 2.6, "size", 7.5);
  structures.forEach((s, r) => {
    const c = color.get(s), y = dy(r);
    const label = s === "Other" ? "other / low-count" : "exons " + s;
    const w = measure(label, 6.5), pad = 0.25 * 6.5 + 1, xr = ax(gx0 - 0.012);
    rect(xr - w - pad, y - 6.5 / 2 - pad, w + 2 * pad, 6.5 + 2 * pad, c, ` rx="${(0.25 * 6.5 + 1).toFixed(2)}"`);
    text(xr, y + 2.3, label, 6.5, { anchor: "end", fill: isDark(c) ? "white" : "black" });
    if (s === "Other") return;
    const spans = splitStruct(s).map((tok) => {
      const parts = splitRetained(tok).map(baseOf);
      let a = x0.get(parts[0]), z = x0.get(parts[parts.length - 1]) + width.get(parts[parts.length - 1]);
      if (minus) { a = x0.get(parts[parts.length - 1]); z = x0.get(parts[0]) + width.get(parts[0]); }
      if (parts.length === 1 && tok !== parts[0] && rows.has(tok) && rows.has(parts[0]))
        z = a + width.get(parts[0]) * Math.min(1, parseInt(rows.get(tok).length, 10) / Math.max(1, blen.get(parts[0])));
      return [a, z];
    });
    const lo = Math.min(...spans.map((q) => q[0])), hi = Math.max(...spans.map((q) => q[1]));
    out.push(`<line x1="${sx(lo).toFixed(2)}" y1="${y.toFixed(2)}" x2="${sx(hi).toFixed(2)}" y2="${y.toFixed(2)}" stroke="#8c8c8c" stroke-width="0.7"/>`);
    for (const [a, z] of spans) rect(sx(a), y - 0.3 * rowH, sx(z) - sx(a), 0.6 * rowH, "#2e6fb5");
    text(ax(gx1 + 0.012), y + 2.3, `${sizes.get(s) ?? ""} bp (${annotated.has(s) ? "annotated" : "novel"})`, 6.5);
  });
  const maxW = R - L;
  const words = note.split(" "), lines = [];
  let cur = "";
  for (const wd of words) { const t = cur ? cur + " " + wd : wd; if (measure(t, 6.5) > maxW && cur) { lines.push(cur); cur = wd; } else cur = t; }
  if (cur) lines.push(cur);
  lines.forEach((ln, i) => text((L + R) / 2, dy(nR + 0.1) + 8 + i * 8.5, ln, 6.5, { anchor: "middle", fill: "#595959" }));

  const pad = 8, vx = box.x0 - pad, vy = Math.min(0, box.y0 - pad), vw = box.x1 - box.x0 + 2 * pad, vh = box.y1 - vy + pad;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${vw.toFixed(0)}" height="${vh.toFixed(0)}" viewBox="${vx.toFixed(2)} ${vy.toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}" font-family="${FONT}">` +
    `<rect x="${vx.toFixed(2)}" y="${vy.toFixed(2)}" width="${vw.toFixed(2)}" height="${vh.toFixed(2)}" fill="white"/>${out.join("")}</svg>`;
}

export async function svgToPng(svg, scale = 200 / 72) {
  const img = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error("Could not draw the plot as PNG")); img.src = url; });
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  const g = c.getContext("2d");
  g.fillStyle = "white"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  return new Promise((ok) => c.toBlob(ok, "image/png"));
}

export function canvasMeasure() {
  const g = document.createElement("canvas").getContext("2d");
  return (t, size) => { g.font = `${size}px ${FONT}`; return g.measureText(t).width; };
}
