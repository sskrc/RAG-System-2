#!/usr/bin/env bash
# Builds the KSS engine: libkss (the player: the Z80 machine, the memory map and the formats that make a KSS image), the chips it plays on (emu2149 the PSG, emu2212 the SCC,
# emu2413 the OPLL, emu8950 the OPL and its ADPCM, emu76489 the SN76489) and the Z80 core kmz80, behind wrapper.c (fm-music-viewer-f7-2026-11-15.md). It runs inside the
# pinned emsdk container (scripts/fm-audio/build-in-container.sh), which hands it:
#   UPSTREAMS_DIR  the verified, unpacked and patched upstream sources, one directory each
#   OUT            where the outputs go
#   FM_AUDIO_COMMON_FLAGS  the flags every engine shares (engines.json "toolchain.flags")
# What is built, and what is left out, is the list below: libkss's kss2vgm.c (a converter, not part of the player) and its examples are not built; and of the drivers of
# kss-drivers (not under libkss's license) only MGSDRV is: kss/drivers/mgsdrv.h, the file of kss-drivers as it is (fm-music-viewer-f14b-2026-11-15.md; its authors let it be
# embedded unmodified, with the credit shown). The others are built out (-DEXCLUDE_DRIVER_KINROU and the like) and the directory has no header of theirs, so a flag left out
# does not build; the formats that need one (MPK OPX BGM MBM) are played when the page gives it.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${UPSTREAMS_DIR:?}" "${OUT:?}" "${FM_AUDIO_COMMON_FLAGS:?}"
up="$UPSTREAMS_DIR"
mkdir -p "$OUT"
# The driver is what its authors made, byte for byte: the build stops if the file is not the one engines.json pins (upstream mgsdrv, vendored.sha256; a test holds the two the same)
# and nothing here rewrites it (the compiler reads it as it is).
mgsdrv_sha256=2e3a3f7f146e1b8e4dc7d5201245114ff2dca8958fc420c222daa2e9c8f799ca
echo "$mgsdrv_sha256  $here/drivers/mgsdrv.h" | sha256sum --check --strict -
[[ "$(ls "$here/drivers")" == mgsdrv.h ]] || { echo "kss/drivers holds a file that is not mgsdrv.h" >&2; exit 1; }
# libkss includes "emu2149/emu2149.h" and so on: the chips side by side in one directory (a fixed path: the compiler writes paths into its output)
objdir=/tmp/fm-audio-work/kss-obj
inc="$objdir/inc"
rm -rf "$objdir"
mkdir -p "$inc"
for id in emu2149 emu2212 emu2413 emu8950 emu76489 kmz80; do ln -s "$up/$id" "$inc/$id"; done
sources=(
  "$here/wrapper.c"
  "$up/libkss/src/kssplay.c"
  "$up/libkss/src/kss/bgm2kss.c"
  "$up/libkss/src/kss/kss.c"
  "$up/libkss/src/kss/kss2kss.c"
  "$up/libkss/src/kss/kssload.c"
  "$up/libkss/src/kss/mbm2kss.c"
  "$up/libkss/src/kss/mgs2kss.c"
  "$up/libkss/src/kss/mpk2kss.c"
  "$up/libkss/src/kss/opx2kss.c"
  "$up/libkss/src/vm/detect.c"
  "$up/libkss/src/vm/mmap.c"
  "$up/libkss/src/vm/vm.c"
  "$up/libkss/src/filters/dc_filter.c"
  "$up/libkss/src/filters/filter.c"
  "$up/libkss/src/filters/rc_filter.c"
  "$up/libkss/src/rconv/psg_rconv.c"
  "$up/emu2149/emu2149.c"
  "$up/emu2212/emu2212.c"
  "$up/emu2413/emu2413.c"
  "$up/emu8950/emu8950.c"
  "$up/emu8950/emuadpcm.c"
  "$up/emu76489/emu76489.c"
  "$up/kmz80/kmz80.c"
  "$up/kmz80/kmz80c.c"
  "$up/kmz80/kmdmg.c"
  "$up/kmz80/kmevent.c"
  "$up/kmz80/kmr800.c"
  "$up/kmz80/kmz80t.c"
)
# kssload.c opens files and reads a ZIP (KSS_load_file): nothing of it is the page's way in, but its functions are libkss's own and cost a few KB of the glue's stubs.
# -DNDEBUG: libkss's asserts are about states a song cannot reach through the wrapper (a slot or a bank outside its table); an assert in a WASM is a trap that
# would end the module, so the checks are left out of the build, and the wrapper and the patch keep the numbers in range.
# -Wno-incompatible-function-pointer-types: libkss gives kmz80's event table the handlers by a pointer type of no prototype, as the C of 2001 did; the calls pass the same words.
# The memory: the pool of the wrapper (12 MiB), the song and its KSS image (2 MiB each at the most) and two players (the banks of a song are copied for each: 2 MiB each) fit in
# the half of what the common flags say; with no memory left malloc gives a null pointer (the wrapper answers with an error) and the module does not abort.
objects=()
# libkss leaves a driver out with its own flag (not -DEXCLUDE_DRIVER_ALL, which would take MGSDRV too): MPK 1.06 and 1.03 share one.
driver_flags=(-DEXCLUDE_DRIVER_KINROU -DEXCLUDE_DRIVER_OPX4KSS -DEXCLUDE_DRIVER_MBR143 -DEXCLUDE_DRIVER_MPK106)
# shellcheck disable=SC2086 # the common flags are a list
for src in "${sources[@]}"; do
  obj="$objdir/$(basename "$(dirname "$src")")-$(basename "$src").o"
  emcc $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -std=gnu11 "${driver_flags[@]}" -DNDEBUG -Wno-incompatible-function-pointer-types \
    -I"$inc" -I"$up/libkss/src" -I"$here" -c "$src" -o "$obj"
  objects+=("$obj")
done
# shellcheck disable=SC2086
emcc $FM_AUDIO_COMMON_FLAGS "${objects[@]}" \
  -sMAXIMUM_MEMORY=134217728 \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAP32,HEAPU32 \
  -sABORTING_MALLOC=0 \
  -o "$OUT/kss.mjs"
rm -rf "$objdir"
