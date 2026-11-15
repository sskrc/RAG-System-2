#!/usr/bin/env bash
# Builds the MUCOM88 MML engine's chip: ymfm's YM2608 behind common/ymfm_host.cpp and wrapper.cpp (fm-music-viewer-f14c-2026-11-15.md). The
# compiler and the sequencer of the MML are TypeScript (apps/frontend-web); there is no driver here, and no 98fmplayer. It runs inside the
# pinned emsdk container (scripts/fm-audio/build-in-container.sh), which hands it:
#   UPSTREAMS_DIR  the verified, unpacked and patched upstream sources, one directory each
#   OUT            where the outputs go
#   FM_AUDIO_COMMON_FLAGS  the flags every engine shares (engines.json "toolchain.flags")
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${UPSTREAMS_DIR:?}" "${OUT:?}" "${FM_AUDIO_COMMON_FLAGS:?}"
common="$here/../common"
ymfm="$UPSTREAMS_DIR/ymfm/src"
mkdir -p "$OUT"
# ymfm_host.cpp includes ymfm_opn.cpp itself (the FM engine's templates are instantiated there): it is not built on its own.
cxx_sources=(
  "$here/wrapper.cpp"
  "$common/ymfm_host.cpp"
  "$ymfm/ymfm_ssg.cpp"
  "$ymfm/ymfm_adpcm.cpp"
)
# Objects in a directory of a fixed name (the compiler writes paths into its output: the same bytes twice need the same directory).
# -DNDEBUG: ymfm asserts on states a song cannot reach through the host; an assert in a WASM is a trap that would end the module.
# The memory: the host's FIFO of PCM (256 KiB), the ADPCM-B memory (256 KiB) and ymfm's own few kilobytes are all static; nothing allocates after
# the module has started, so the 32 MiB ceiling is far above what is used.
objdir=/tmp/fm-audio-work/muc-obj
rm -rf "$objdir"
mkdir -p "$objdir"
objects=()
# shellcheck disable=SC2086 # the common flags are a list
for src in "${cxx_sources[@]}"; do
  obj="$objdir/$(basename "$src").o"
  em++ $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -std=c++17 -DNDEBUG -I"$ymfm" -I"$common" -c "$src" -o "$obj"
  objects+=("$obj")
done
# shellcheck disable=SC2086
em++ $FM_AUDIO_COMMON_FLAGS "${objects[@]}" \
  -sMAXIMUM_MEMORY=33554432 \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAP32,HEAPU32 \
  -sABORTING_MALLOC=0 \
  -o "$OUT/muc.mjs"
rm -rf "$objdir"
