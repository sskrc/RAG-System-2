#!/usr/bin/env bash
# Builds the probe engine. It runs inside the pinned emsdk container
# (scripts/fm-audio/build-in-container.sh), which hands it:
#   UPSTREAMS_DIR  the verified, unpacked and patched upstream sources, one directory each
#   OUT            where the outputs go
#   FM_AUDIO_COMMON_FLAGS  the flags every engine shares (engines.json "toolchain.flags")
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${UPSTREAMS_DIR:?}" "${OUT:?}" "${FM_AUDIO_COMMON_FLAGS:?}"
ymfm="$UPSTREAMS_DIR/ymfm/src"
mkdir -p "$OUT"
# shellcheck disable=SC2086 # the common flags are a list
em++ $FM_AUDIO_COMMON_FLAGS -std=c++14 -I"$ymfm" \
  "$here/wrapper.cpp" "$ymfm/ymfm_opn.cpp" "$ymfm/ymfm_ssg.cpp" "$ymfm/ymfm_adpcm.cpp" \
  -sEXPORTED_FUNCTIONS=_fm_probe_init,_fm_probe_render,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=HEAP16 \
  -o "$OUT/ymfm-probe.mjs"
