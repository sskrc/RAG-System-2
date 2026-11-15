#!/usr/bin/env bash
# Builds the MDX engine: mdxmini's driver (the MXDRV driver and the PCM8 mixer: patched, patches/mdxmini-safety.patch) and Nuked-OPM (the YM2151),
# behind wrapper.c; opm_glue.c answers the calls the driver makes of a YM2151 with opm_nuked.c (fm-music-viewer-f6-2026-11-15.md). mdxmini's own
# YM2151 emulator (src/ym2151.c) is NOT built, and no file of the engine reads its header. It runs inside the pinned emsdk container
# (scripts/fm-audio/build-in-container.sh), which hands it:
#   UPSTREAMS_DIR  the verified, unpacked and patched upstream sources, one directory each
#   OUT            where the outputs go
#   FM_AUDIO_COMMON_FLAGS  the flags every engine shares (engines.json "toolchain.flags")
# What is built, and what is left out (the players and the platform code of mdxmini, its NLG log writer, its YM2151 emulator), is the list below.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${UPSTREAMS_DIR:?}" "${OUT:?}" "${FM_AUDIO_COMMON_FLAGS:?}"
mdx="$UPSTREAMS_DIR/mdxmini/src"
nuked="$UPSTREAMS_DIR/nuked-opm"
mkdir -p "$OUT"
# mdxmini's own files (the driver and the mixer), and Nuked-OPM's.
mdx_sources=(
  "$mdx/mdxfile.c"
  "$mdx/mdxmini.c"
  "$mdx/mdxmml_ym2151.c"
  "$mdx/mdx2151.c"
  "$mdx/pcm8.c"
  "$mdx/pdxfile.c"
)
our_sources=(
  "$here/wrapper.c"
  "$here/opm_glue.c"
  "$here/opm_nuked.c"
  "$nuked/opm.c"
)
# Every file is compiled one by one and linked. The objects go in a directory of a fixed name: the compiler writes paths into its output, and a
# build that names a new directory each time is not the same bytes twice (build-in-container.sh runs us in /tmp/fm-audio-work).
# The memory: what the engine can hold at most is the pool of the wrapper (16 MiB), the decoded PDX (at most 6 MiB of ADPCM is decoded, 10 bytes
# for each, twice while a second PDX replaces the first) and the library's own few hundred KiB; the common flags' 256 MiB are what the allocator
# can grow to. With no memory left, malloc gives a null pointer (the wrapper answers with an error) and the module does not abort.
objdir=/tmp/fm-audio-work/mdx-obj
rm -rf "$objdir"
mkdir -p "$objdir"
objects=()
cflags=(-Wno-unused-command-line-argument -Wno-unknown-attributes -w -std=gnu11 -fno-strict-aliasing "-I$mdx" "-I$nuked" "-I$here")
# shellcheck disable=SC2086 # the common flags are a list
for src in "${mdx_sources[@]}" "${our_sources[@]}"; do
  obj="$objdir/$(basename "$src").o"
  emcc $FM_AUDIO_COMMON_FLAGS "${cflags[@]}" -c "$src" -o "$obj"
  objects+=("$obj")
done
# shellcheck disable=SC2086
emcc $FM_AUDIO_COMMON_FLAGS "${objects[@]}" \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAP32,HEAPU32 \
  -sABORTING_MALLOC=0 \
  -o "$OUT/mdx.mjs"
rm -rf "$objdir"
