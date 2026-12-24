#!/usr/bin/env bash
# Builds the native harness of the register-log engine (harness.cpp with the engine's own song.cpp, chips.cpp, inflate.cpp and wrapper.cpp) against
# the pinned ymfm (fm-music-viewer-f5-2026-11-20.md). The upstream is unpacked once on the disk (not /tmp: it may be memory).
#
#   scripts/fm-audio/vgm-test/native/build.sh OUT [flags]      e.g.  build.sh ~/f5-work/h-asan -fsanitize=address,undefined -g -O1
#   VGM_OBJ_DIR=D                         keeps the objects in D (mutation builds)
#
# FM_AUDIO_NATIVE_UP names where the upstream goes (default ~/.cache/fm-audio-native). Heavy with sanitizers: run it as
#   ~/claude-heavy.sh -- <this script>
set -euo pipefail
out="${1:?usage: build.sh OUT [flags]}"
shift
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
app="$root/apps/fm-audio"
here="$root/scripts/fm-audio/vgm-test/native"
up="${FM_AUDIO_NATIVE_UP:-$HOME/.cache/fm-audio-native}"
mkdir -p "$up"
tarballs=("$app"/.cache/upstream/ymfm-*.tar.gz)
tarball="${tarballs[0]}"
tag="ymfm-$(basename "$tarball" .tar.gz | sed 's/.*-//')"
if [[ ! -d "$up/$tag" ]]; then
  mkdir -p "$up/$tag.tmp"
  tar -xzf "$tarball" -C "$up/$tag.tmp" --strip-components=1
  mv "$up/$tag.tmp" "$up/$tag"
fi
ymfm="$up/$tag/src"
# zlib's contrib/puff (the engine's inflate), as it is in the pinned tarball
tarballs=("$app"/.cache/upstream/zlib-puff-*.tar.gz)
ptar="${tarballs[0]}"
ptag="zlib-puff-$(basename "$ptar" .tar.gz | sed 's/.*-//')"
if [[ ! -d "$up/$ptag" ]]; then
  mkdir -p "$up/$ptag.tmp"
  tar -xzf "$ptar" -C "$up/$ptag.tmp" --strip-components=1
  mv "$up/$ptag.tmp" "$up/$ptag"
fi
puff="$up/$ptag/contrib/puff"
if [[ -n "${VGM_OBJ_DIR:-}" ]]; then
  obj="$VGM_OBJ_DIR"
  mkdir -p "$obj"
else
  obj="$(mktemp -d "$up/obj.XXXXXX")"
  trap 'rm -rf "$obj"' EXIT
fi
# the flags of apps/fm-audio/vgm/build.sh
cxx=(g++ -std=c++17 -fno-rtti -fno-exceptions -DNDEBUG "-I$ymfm" "-I$app/vgm" "-I$puff" "$@")
objs=()
for f in "$ymfm"/ymfm_opn.cpp "$ymfm"/ymfm_opm.cpp "$ymfm"/ymfm_opl.cpp "$ymfm"/ymfm_adpcm.cpp "$ymfm"/ymfm_ssg.cpp "$ymfm"/ymfm_pcm.cpp \
         "$app"/vgm/song.cpp "$app"/vgm/chips.cpp "$app"/vgm/inflate.cpp "$app"/vgm/wrapper.cpp "$here"/harness.cpp; do
  o="$obj/$(basename "$f").o"
  "${cxx[@]}" -c "$f" -o "$o" &
  objs+=("$o")
done
gcc -std=gnu11 -DNDEBUG "$@" -c "$puff/puff.c" -o "$obj/puff.c.o" &
objs+=("$obj/puff.c.o")
wait
g++ "$@" -o "$out" "${objs[@]}" -lm
