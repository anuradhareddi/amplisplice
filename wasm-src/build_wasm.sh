#!/usr/bin/env bash
# Rebuilds minimap2.wasm and fqprep.wasm. Needs git and Python (for the Zig compiler).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$(dirname "$HERE")"
WORK="${WORK:-$(mktemp -d)}"; mkdir -p "$WORK"
python3 -m pip install --quiet ziglang==0.17.1 || python3 -m pip install --quiet --break-system-packages ziglang==0.17.1
ZIG="python3 -m ziglang"
cd "$WORK"
git clone -q --depth 1 --branch v2.31 https://github.com/lh3/minimap2
git clone -q --depth 1 --branch v1.3.1 https://github.com/madler/zlib
git clone -q --depth 1 --branch v0.8.2 https://github.com/simd-everywhere/simde
mkdir -p build && cd build
for f in adler32 crc32 deflate inflate inffast inftrees trees zutil gzlib gzread gzwrite gzclose compress uncompr; do
  $ZIG cc -target wasm32-wasi -O2 -DZ_HAVE_UNISTD_H -c ../zlib/$f.c -o z_$f.o
done
F="-target wasm32-wasi -O3 -msimd128 -DHAVE_KALLOC -DUSE_SIMDE -DSIMDE_ENABLE_NATIVE_ALIASES -DSIMDE_FLOAT16_API=SIMDE_FLOAT16_API_PORTABLE -D__SSE2__ -D__SSE4_1__ \
   -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN -I../simde -I../zlib -I../minimap2"
sed 's/return r.ru_maxrss \* 1024;/return 0;/; s/return r.ru_maxrss;/return 0;/' ../minimap2/misc.c > misc.c
for f in kalloc bseq sketch sdust options index lchain align hit seed jump map format pe esterr splitidx \
         ksw2_ll_sse ksw2_extz2_sse ksw2_extd2_sse ksw2_exts2_sse main; do
  $ZIG cc $F -c ../minimap2/$f.c -o m_$f.o
done
$ZIG cc $F -c misc.c -o m_misc.o
$ZIG cc $F -c "$HERE/kthread_serial.c" -o m_kthread.o
$ZIG cc -target wasm32-wasi -O3 -s m_*.o z_*.o -o "$OUT/minimap2.wasm" \
  -lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-mman -Wl,-z,stack-size=8388608
$ZIG cc -target wasm32-wasi -O2 -s -I../minimap2 -I../zlib "$HERE/fqprep.c" z_*.o -o "$OUT/fqprep.wasm" -lm
echo "Built $OUT/minimap2.wasm and $OUT/fqprep.wasm"
