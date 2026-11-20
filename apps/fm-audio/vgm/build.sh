#!/usr/bin/env bash
# Builds the register-log engine (VGM, VGZ, S98, GYM, DRO): this directory's player and chips with ymfm's FM chips. It runs inside the pinned emsdk
# container (scripts/fm-audio/build-in-container.sh), which hands it:
#   UPSTREAMS_DIR  the verified, unpacked and patched upstream sources, one directory each
#   OUT            where the outputs go
#   FM_AUDIO_COMMON_FLAGS  the flags every engine shares (engines.json "toolchain.flags")
# -DNDEBUG: an assert in a WASM is a trap that ends the module; the limits are the engine's own (song.h, wrapper.cpp) and the ASan and UBSan fuzz of
# scripts/fm-audio/vgm-test says where a file can still reach a wrong index.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${UPSTREAMS_DIR:?}" "${OUT:?}" "${FM_AUDIO_COMMON_FLAGS:?}"
ymfm="$UPSTREAMS_DIR/ymfm/src"
puff="$UPSTREAMS_DIR/zlib-puff/contrib/puff"
mkdir -p "$OUT"
cxx_sources=(
  "$here/wrapper.cpp"
  "$here/song.cpp"
  "$here/chips.cpp"
  "$here/inflate.cpp"
  "$ymfm/ymfm_opn.cpp"
  "$ymfm/ymfm_opm.cpp"
  "$ymfm/ymfm_opl.cpp"
  "$ymfm/ymfm_adpcm.cpp"
  "$ymfm/ymfm_ssg.cpp"
  "$ymfm/ymfm_pcm.cpp"
)
# A fixed directory name for the objects (the compiler writes paths into its output: build-in-container.sh runs us in /tmp/fm-audio-work).
objdir=/tmp/fm-audio-work/vgm-obj
rm -rf "$objdir"
mkdir -p "$objdir"
objects=()
for src in "${cxx_sources[@]}"; do
  obj="$objdir/$(basename "$src").o"
  # shellcheck disable=SC2086 # the common flags are a list
  em++ $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -std=c++17 -DNDEBUG -I"$ymfm" -I"$here" -I"$puff" -c "$src" -o "$obj"
  objects+=("$obj")
done
# The memory: a song of 16 MiB, what it unpacks to (24 MiB at the most), the PCM bank (8 MiB) and two ADPCM memories (16 MiB each) and the chips; 192 MiB
# leave room for the allocator. With no memory left malloc gives a null pointer and the engine answers ERR_NOMEM; the module does not abort.
# shellcheck disable=SC2086
# puff.c is C (zlib's, unmodified); it leaves its input by setjmp and longjmp
# shellcheck disable=SC2086
emcc $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -std=gnu11 -DNDEBUG -c "$puff/puff.c" -o "$objdir/puff.o"
objects+=("$objdir/puff.o")
# shellcheck disable=SC2086
em++ $FM_AUDIO_COMMON_FLAGS "${objects[@]}" \
  -sMAXIMUM_MEMORY=201326592 \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAP32,HEAPU32 \
  -sABORTING_MALLOC=0 \
  -o "$OUT/vgm.mjs"
rm -rf "$objdir"
