#!/usr/bin/env bash
# Builds the native harness of the KSS engine (harness.c and fuzz.inc, with the engine's own wrapper.c) against the pinned upstreams
# (fm-music-viewer-f7-2026-11-15.md), and the reference player (ref.c) against the same upstreams without the patch: libkss's own player,
# the one the engine's PCM is checked against. The upstreams are unpacked and patched on the disk (not /tmp: it may be memory) the first time.
#
#   scripts/fm-audio/kss-test/native/build.sh OUT_DIR [flags]      e.g.  build.sh ~/f7-work/asan -fsanitize=address,undefined -g -O1
#       OUT_DIR/harness   the engine's wrapper and the patched libkss
#       OUT_DIR/ref       the unpatched libkss, driven as kss2wav drives it
#
# FM_AUDIO_NATIVE_UP names where the upstreams go (default ~/.cache/fm-audio-native). The build is heavy with sanitizers: run it as
#   ~/claude-heavy.sh -- <this script>
# The harness holds what kss.wasm holds of kss-drivers: MGSDRV (apps/fm-audio/kss/drivers/mgsdrv.h) and none of the others (built out as kss/build.sh does);
# the others are given from a directory (--drivers). The reference holds none (-DEXCLUDE_DRIVER_ALL): it takes all it plays from a directory, MGSDRV's bytes too
# (mgsdrv.bin, made from the same header by a script of its own: kss-engine.test.mjs), which is what makes the two PCMs the same only if the bundled bytes are the ones.
set -euo pipefail
out="${1:?usage: build.sh OUT_DIR [flags]}"
shift
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
app="$root/apps/fm-audio"
here="$root/scripts/fm-audio/kss-test/native"
up="${FM_AUDIO_NATIVE_UP:-$HOME/.cache/fm-audio-native}"
mkdir -p "$up" "$out"
unpack() { # name tarball patched
  local dest="$up/$1"
  [[ "$3" == patched ]] && dest="$up/$1-patched"
  [[ -d "$dest" ]] && return 0
  mkdir -p "$dest.tmp"
  tar -xzf "$app/.cache/upstream/$2" -C "$dest.tmp" --strip-components=1
  if [[ "$3" == patched ]]; then
    patch -p1 -d "$dest.tmp" <"$app/patches/$1-safety.patch" >/dev/null
  fi
  mv "$dest.tmp" "$dest"
}
tarball() { (cd "$app/.cache/upstream" && ls "$1"-*.tar.gz); }
for id in emu2149 emu2212 emu2413 emu8950 emu76489 kmz80; do unpack "$id" "$(tarball $id)" plain; done
unpack emu76489 "$(tarball emu76489)" patched
unpack libkss "$(tarball libkss)" plain
unpack libkss "$(tarball libkss)" patched
unpack kmz80 "$(tarball kmz80)" patched
# libkss includes "emu2149/emu2149.h" and so on: one directory with them side by side; the patched one has our patch of kmz80 in it
inc="$up/inc"
incp="$up/inc-patched"
mkdir -p "$inc" "$incp"
for id in emu2149 emu2212 emu2413 emu8950 emu76489 kmz80; do ln -sfn "$up/$id" "$inc/$id"; ln -sfn "$up/$id" "$incp/$id"; done
ln -sfn "$up/kmz80-patched" "$incp/kmz80"
ln -sfn "$up/emu76489-patched" "$incp/emu76489"
chips_of() { # the directories of kmz80 and of emu76489; one source per line
  printf '%s\n' "$up/emu2149/emu2149.c" "$up/emu2212/emu2212.c" "$up/emu2413/emu2413.c" "$up/emu8950/emu8950.c" "$up/emu8950/emuadpcm.c" "$2/emu76489.c"
  for f in kmz80 kmz80c kmdmg kmevent kmr800 kmz80t; do echo "$1/$f.c"; done
}
# libkss's own sources: what its CMakeLists globs (kss2vgm.c is not part of the player)
libkss_sources() { printf '%s\n' "$1"/src/kssplay.c "$1"/src/kss/*.c "$1"/src/vm/*.c "$1"/src/filters/*.c "$1"/src/rconv/*.c; }
# The gcc of today refuses the pointer types libkss passes to kmevent (the calls are by the same signature in effect): the same flag the WASM build has.
cflags=(-std=gnu11 -DFM98_TEST_HOOKS -Wall -Wno-unused -Wno-incompatible-pointer-types -Wno-int-conversion -fno-fast-math "$@")
engine_drivers=(-DEXCLUDE_DRIVER_KINROU -DEXCLUDE_DRIVER_OPX4KSS -DEXCLUDE_DRIVER_MBR143 -DEXCLUDE_DRIVER_MPK106 "-I$app/kss")
# the engine: the wrapper, the harness and the patched libkss
patched="$up/libkss-patched"
mapfile -t sources < <(libkss_sources "$patched"; chips_of "$up/kmz80-patched" "$up/emu76489-patched")
gcc "${cflags[@]}" "${engine_drivers[@]}" "-I$incp" "-I$patched/src" -o "$out/harness" "$app/kss/wrapper.c" "$here/harness.c" "${sources[@]}" -lm
# the reference: libkss as it is
plain="$up/libkss"
mapfile -t sources < <(libkss_sources "$plain"; chips_of "$up/kmz80" "$up/emu76489")
gcc "${cflags[@]}" -DEXCLUDE_DRIVER_ALL "-I$inc" "-I$plain/src" -o "$out/ref" "$here/ref.c" "${sources[@]}" -lm
