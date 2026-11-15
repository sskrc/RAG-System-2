#!/usr/bin/env bash
# Builds the FMP engine: 98fmplayer's FMP driver (FMP and PLAY6: .opi .ovi .ozi .m26 .m86) and libopna, and ymfm (behind
# common/ymfm_host.cpp), behind wrapper.c; common/fm98_common.c is what it shares with the PMD engine (fm-music-viewer-f3-2026-11-15.md). It runs inside the
# pinned emsdk container (scripts/fm-audio/build-in-container.sh), which hands it:
#   UPSTREAMS_DIR  the verified, unpacked and patched upstream sources, one directory each
#   OUT            where the outputs go
#   FM_AUDIO_COMMON_FLAGS  the flags every engine shares (engines.json "toolchain.flags")
# What is built, and what is left out (the screen, the PMD driver, the platform code), is the list below.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${UPSTREAMS_DIR:?}" "${OUT:?}" "${FM_AUDIO_COMMON_FLAGS:?}"
common="$here/../common"
up="$UPSTREAMS_DIR/98fmplayer"
ymfm="$UPSTREAMS_DIR/ymfm/src"
mkdir -p "$OUT"
sources=(
  "$here/wrapper.c"
  "$common/fm98_common.c"
  "$up/common/fmplayer_work_opna.c"
  "$up/fmdriver/fmdriver_common.c"
  "$up/fmdriver/fmdriver_fmp.c"
  "$up/fmdriver/ppz8.c"
  "$up/libopna/opna.c"
  "$up/libopna/opnafm.c"
  "$up/libopna/opnaadpcm.c"
  "$up/libopna/opnadrum.c"
  "$up/libopna/opnassg.c"
  "$up/libopna/opnassg-sinc-c.c"
  "$up/libopna/opnatimer.c"
  "$up/tonedata/tonedata.c"
)
# ymfm_host.cpp (apps/fm-audio/common: the PMD engine and the FMP engine share it, with fm98_common.c) includes ymfm_opn.cpp itself (the FM engine's templates are instantiated there): it is not built on its own.
cxx_sources=(
  "$common/ymfm_host.cpp"
  "$ymfm/ymfm_ssg.cpp"
  "$ymfm/ymfm_adpcm.cpp"
)
# C and C++ are compiled one by one (-std=gnu11 is a C option and -std=c++17 a C++ one: one emcc line cannot give both) and
# linked. The objects go in a directory of a fixed name: the compiler writes paths into its output, and a build that names a new
# directory each time is not the same bytes twice (build-in-container.sh runs us in /tmp/fm-audio-work).
# -fno-rtti and -fno-exceptions of the common flags are for C++ and do nothing for C. libopna's header
# asks gcc for optimize(3) on a function; clang does not know that attribute, and says so.
# -DNDEBUG: ymfm asserts on states a song cannot reach through the host (an index outside its registers); an assert in a
# WASM is a trap that would end the module, so the checks are left out of the build, and the host keeps the indexes in range.
# The memory: what the engine can hold at most is the pool of the wrapper (12 MiB), the one decoded PPZ bank
# (16 MiB at the most) and the engine's own 1.5 MiB (the ymfm host's FIFO of PCM, 256 KiB, is static and in
# that): the PMD engine's 128 MiB leave room for the allocator and are half what the common flags say. A flag later in the line wins. With no memory left, malloc gives a null pointer
# (the wrapper answers with an error) and the module does not abort; the ymfm host allocates nothing after the module has
# started.
objdir=/tmp/fm-audio-work/fmp-obj
rm -rf "$objdir"
mkdir -p "$objdir"
objects=()
# shellcheck disable=SC2086 # the common flags are a list
for src in "${sources[@]}"; do
  obj="$objdir/$(basename "$src").o"
  emcc $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -Wno-unknown-attributes -std=gnu11 -I"$up" -I"$common" -I"$here" \
    -DLIBOPNA_ENABLE_LEVELDATA -c "$src" -o "$obj"
  objects+=("$obj")
done
# shellcheck disable=SC2086
for src in "${cxx_sources[@]}"; do
  obj="$objdir/$(basename "$src").o"
  em++ $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -std=c++17 -DNDEBUG -I"$ymfm" -I"$common" -c "$src" -o "$obj"
  objects+=("$obj")
done
# shellcheck disable=SC2086
em++ $FM_AUDIO_COMMON_FLAGS "${objects[@]}" \
  -sMAXIMUM_MEMORY=134217728 \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAP32,HEAPU32 \
  -sABORTING_MALLOC=0 \
  -o "$OUT/fmp.mjs"
rm -rf "$objdir"
