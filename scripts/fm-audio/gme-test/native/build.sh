#!/usr/bin/env bash
# Builds the native harness of the GME engine (harness.cpp and fuzz.inc, with the engine's own wrapper.cpp) against the pinned libgme
# (fm-music-viewer-f8-2026-11-15.md). The upstream is unpacked and patched on the disk (not /tmp: it may be memory) the first time.
# The PMD and FMP engines have the same (scripts/fm-audio/pmd-test/native/build.sh).
#
#   scripts/fm-audio/gme-test/native/build.sh OUT [flags]      e.g.  build.sh ~/f8-work/h-asan -fsanitize=address,undefined -g -O1
#   GME_PATCHES="gme-spc-state.patch"   which patches to apply (default: all of engines.json's, in its order); "none" for the stock source
#   GME_TREE=D                           builds from the unpacked tree D as it is (the patches are not applied)
#   GME_OBJ_DIR=D                        keeps the objects in D (coverage builds)
#   GME_STOCK=1                          builds the stock reference instead (stock.cpp: libgme's own gme_play, no wrapper): the golden's reference
#
# FM_AUDIO_NATIVE_UP names where the upstream goes (default ~/.cache/fm-audio-native). The build is heavy with sanitizers: run it as
#   ~/claude-heavy.sh -- <this script>
set -euo pipefail
out="${1:?usage: build.sh OUT [flags]}"
shift
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
app="$root/apps/fm-audio"
here="$root/scripts/fm-audio/gme-test/native"
up="${FM_AUDIO_NATIVE_UP:-$HOME/.cache/fm-audio-native}"
mkdir -p "$up"
patches="${GME_PATCHES:-$(python3 -I - "$app/engines.json" <<'PY'
import json, sys
print(" ".join(p["path"].split("/")[-1] for p in json.load(open(sys.argv[1]))["upstreams"]["gme"]["patches"]))
PY
)}"
[[ "$patches" == none ]] && patches=""
# the tag has the patches' contents in it: a patch that is changed is unpacked again
tag="gme-$(for p in $patches; do sha256sum "$app/patches/$p" | cut -c1-8; done | tr -d '\n')"
if [[ -n "${GME_TREE:-}" ]]; then
  tag="" # an unpacked tree to build from as it is (a mutation of the patched source: fm-music-viewer-f8-2026-11-15.md)
elif [[ ! -d "$up/$tag" ]]; then
  mkdir -p "$up/$tag.tmp"
  tar -xzf "$app/.cache/upstream/$(cd "$app/.cache/upstream" && ls gme-*.tar.gz)" -C "$up/$tag.tmp" --strip-components=1
  for p in $patches; do patch -p1 -d "$up/$tag.tmp" <"$app/patches/$p" >/dev/null; done
  mv "$up/$tag.tmp" "$up/$tag"
fi
gme="${GME_TREE:-$up/$tag}"
src="$gme/gme"
if [[ -n "${GME_OBJ_DIR:-}" ]]; then
  obj="$GME_OBJ_DIR" # kept (for gcov: the .gcno files are next to the objects)
  mkdir -p "$obj"
else
  obj="$(mktemp -d "$up/obj.XXXXXX")"
  trap 'rm -rf "$obj"' EXIT
fi
names=(gme Blip_Buffer Classic_Emu Data_Reader Dual_Resampler Effects_Buffer Fir_Resampler Gme_File M3u_Playlist Multi_Buffer Music_Emu
  Ay_Apu Ay_Cpu Ay_Emu Gb_Apu Gb_Cpu Gb_Oscs Gbs_Emu Hes_Apu Hes_Apu_Adpcm Hes_Cpu Hes_Emu
  Nes_Apu Nes_Cpu Nes_Fme7_Apu Nes_Namco_Apu Nes_Oscs Nes_Vrc6_Apu Nes_Fds_Apu Nes_Vrc7_Apu Nsf_Emu Nsfe_Emu
  Sap_Apu Sap_Cpu Sap_Emu Snes_Spc Spc_Cpu Spc_Dsp Spc_Emu Spc_Filter)
# the flags of apps/fm-audio/gme/build.sh (and CMake's for libgme)
cxx=(g++ -fwrapv -fno-rtti -fno-exceptions -DBLARGG_LITTLE_ENDIAN=1 "-DGME_TYPE_LIST=gme_ay_type,gme_gbs_type,gme_hes_type,gme_nsf_type,gme_nsfe_type,gme_sap_type,gme_spc_type" -std=c++17 "-I$src" "-I$gme" "$@")
objs=()
for n in "${names[@]}"; do
  "${cxx[@]}" -c "$src/$n.cpp" -o "$obj/$n.o" &
  objs+=("$obj/$n.o")
done
gcc -fwrapv -DBLARGG_LITTLE_ENDIAN=1 "$@" -c "$src/ext/emu2413.c" -o "$obj/emu2413.o" &
objs+=("$obj/emu2413.o")
if [[ "${GME_STOCK:-}" == 1 ]]; then
  "${cxx[@]}" "-I$here" -c "$here/stock.cpp" -o "$obj/stock.o" &
  objs+=("$obj/stock.o")
else
  "${cxx[@]}" "-I$here" -c "$app/gme/wrapper.cpp" -o "$obj/wrapper.o" &
  "${cxx[@]}" "-I$here" -c "$here/harness.cpp" -o "$obj/harness.o" &
  objs+=("$obj/wrapper.o" "$obj/harness.o")
fi
wait
g++ "$@" -o "$out" "${objs[@]}" -lm
