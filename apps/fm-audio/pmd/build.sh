#!/usr/bin/env bash
# Builds the PMD engine: 98fmplayer's PMD driver and libopna behind wrapper.c. It runs inside the
# pinned emsdk container (scripts/fm-audio/build-in-container.sh), which hands it:
#   UPSTREAMS_DIR  the verified, unpacked and patched upstream sources, one directory each
#   OUT            where the outputs go
#   FM_AUDIO_COMMON_FLAGS  the flags every engine shares (engines.json "toolchain.flags")
# What is built, and what is left out (the screen, FMP, the platform code), is the list below.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${UPSTREAMS_DIR:?}" "${OUT:?}" "${FM_AUDIO_COMMON_FLAGS:?}"
up="$UPSTREAMS_DIR/98fmplayer"
mkdir -p "$OUT"
sources=(
  "$here/wrapper.c"
  "$up/common/fmplayer_work_opna.c"
  "$up/fmdriver/fmdriver_common.c"
  "$up/fmdriver/fmdriver_pmd.c"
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
# -fno-rtti and -fno-exceptions of the common flags are for C++ and do nothing for C. libopna's header
# asks gcc for optimize(3) on a function; clang does not know that attribute, and says so.
# The memory: what the engine can hold at most is the pool of the wrapper (12 MiB), two decoded PPZ banks
# (16 MiB each at the most) and the engine's own 1.5 MiB. 40 MiB were measured with all of it held at once
# (scripts/fm-audio/pmd-test); 128 MiB leaves room for the allocator and is half what the common flags
# say. A flag later in the line wins. With no memory left, malloc gives a null pointer (the wrapper
# answers with an error) and the module does not abort.
# shellcheck disable=SC2086 # the common flags are a list
emcc $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -Wno-unknown-attributes -std=gnu11 -I"$up" \
  -DLIBOPNA_ENABLE_LEVELDATA \
  "${sources[@]}" \
  -sMAXIMUM_MEMORY=134217728 \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAP32,HEAPU32 \
  -sABORTING_MALLOC=0 \
  -o "$OUT/pmd.mjs"
