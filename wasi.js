export class ExitError extends Error { constructor(code) { super("exit " + code); this.code = code; } }

export function runWasi(module, args, files, onText, onFileWrite) {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const outputs = {};
  const fds = new Map();
  fds.set(0, { kind: "stdin" }); fds.set(1, { kind: "out", text: "" }); fds.set(2, { kind: "out", text: "" });
  fds.set(3, { kind: "dir", name: "/" });
  let nextFd = 4, mem;
  const view = () => new DataView(mem.buffer), u8 = () => new Uint8Array(mem.buffer);
  const str = (p, n) => dec.decode(u8().slice(p, p + n));
  const iovs = (p, n) => { const v = view(), r = []; for (let i = 0; i < n; i++) r.push([v.getUint32(p + 8 * i, true), v.getUint32(p + 8 * i + 4, true)]); return r; };
  const flush = (fd) => { const f = fds.get(fd); const lines = f.text.split("\n"); f.text = lines.pop(); for (const l of lines) onText && onText(fd, l); };
  const imp = {
    args_sizes_get(pc, ps) { const v = view(); v.setUint32(pc, args.length, true); v.setUint32(ps, args.reduce((s, a) => s + enc.encode(a).length + 1, 0), true); return 0; },
    args_get(pa, pb) { const v = view(), m = u8(); for (const a of args) { v.setUint32(pa, pb, true); pa += 4; const b = enc.encode(a); m.set(b, pb); m[pb + b.length] = 0; pb += b.length + 1; } return 0; },
    clock_time_get(id, prec, p) { view().setBigUint64(p, BigInt(Math.round(performance.now() * 1e6)), true); return 0; },
    fd_prestat_get(fd, p) { const f = fds.get(fd); if (!f || f.kind !== "dir") return 8; const v = view(); v.setUint8(p, 0); v.setUint32(p + 4, 1, true); return 0; },
    fd_prestat_dir_name(fd, p, n) { u8()[p] = 47; return 0; },
    fd_fdstat_get(fd, p) { const f = fds.get(fd); if (!f) return 8; const v = view(); v.setUint8(p, f.kind === "dir" ? 3 : f.kind === "file" || f.kind === "wfile" ? 4 : 2); v.setUint16(p + 2, 0, true); v.setBigUint64(p + 8, 0xffffffffn, true); v.setBigUint64(p + 16, 0xffffffffn, true); return 0; },
    fd_fdstat_set_flags() { return 0; },
    path_open(dirfd, dflags, pp, pl, oflags, rb, ri, fdflags, pfd) {
      const name = str(pp, pl).replace(/^\/+/, "");
      if (oflags & 1 || oflags & 8) { const f = { kind: "wfile", name, chunks: [] }; if (!onFileWrite) outputs[name] = f.chunks; const fd = nextFd++; fds.set(fd, f); view().setUint32(pfd, fd, true); return 0; }
      if (!(name in files)) return 44;
      const fd = nextFd++; fds.set(fd, { kind: "file", name, data: files[name], pos: 0 }); view().setUint32(pfd, fd, true); return 0;
    },
    fd_read(fd, p, n, pn) {
      const f = fds.get(fd); if (!f || f.kind !== "file") { view().setUint32(pn, 0, true); return fd === 0 ? 0 : 8; }
      let tot = 0; const m = u8();
      for (const [b, l] of iovs(p, n)) { const k = Math.min(l, f.data.length - f.pos); if (k <= 0) break; m.set(f.data.subarray(f.pos, f.pos + k), b); f.pos += k; tot += k; if (k < l) break; }
      view().setUint32(pn, tot, true); return 0;
    },
    fd_write(fd, p, n, pn) {
      const f = fds.get(fd); if (!f) return 8; let tot = 0; const m = u8();
      for (const [b, l] of iovs(p, n)) { const c = m.slice(b, b + l); tot += l; if (f.kind === "wfile") { if (onFileWrite) onFileWrite(f.name, c); else f.chunks.push(c); } else if (f.kind === "out") { f.text += dec.decode(c); } }
      if (f.kind === "out") flush(fd);
      view().setUint32(pn, tot, true); return 0;
    },
    fd_seek(fd, off, wh, p) {
      const f = fds.get(fd); if (!f || f.kind !== "file") return 70;
      const o = Number(off); f.pos = wh === 0 ? o : wh === 1 ? f.pos + o : f.data.length + o;
      view().setBigUint64(p, BigInt(f.pos), true); return 0;
    },
    fd_tell(fd, p) { const f = fds.get(fd); view().setBigUint64(p, BigInt(f && f.pos || 0), true); return 0; },
    fd_close(fd) { fds.delete(fd); return 0; },
    fd_renumber(a, b) { fds.set(b, fds.get(a)); fds.delete(a); return 0; },
    path_remove_directory() { return 63; }, path_unlink_file() { return 63; },
    proc_exit(code) { throw new ExitError(code); },
  };
  const inst = new WebAssembly.Instance(module, { wasi_snapshot_preview1: imp });
  mem = inst.exports.memory;
  let code = 0;
  try { inst.exports._start(); } catch (e) { if (e instanceof ExitError) code = e.code; else throw e; }
  for (const fd of [1, 2]) { const f = fds.get(fd); if (f && f.text) onText && onText(fd, f.text); }
  return { code, outputs };
}
