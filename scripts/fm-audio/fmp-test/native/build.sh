#!/usr/bin/env bash
# Builds the native harness of the FMP engine (harness.c and fuzz.inc, with the engine's own wrapper.c and the
# ymfm_host.cpp and fm98_common.c of apps/fm-audio/common) against the pinned upstreams (fm-music-viewer-f3-2026-11-15.md). The upstreams are
# unpacked and patched on the disk (not /tmp: it may be memory) the first time. The PMD engine has the same
# (scripts/fm-audio/pmd-test/native/build.sh).
#
#   scripts/fm-audio/fmp-test/native/build.sh OUT [flags]      e.g.  build.sh ~/f3-work/h-asan -fsanitize=address,undefined -g -O1
#
# FM_AUDIO_NATIVE_UP names where the upstreams go (default ~/.cache/fm-audio-native). The build is heavy with sanitizers: run it as
#   ~/claude-heavy.sh -- <this script>
set -euo pipefail
out="${1:?usage: build.sh OUT [flags]}"
shift
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
app="$root/apps/fm-audio"
here="$root/scripts/fm-audio/fmp-test/native"
up="${FM_AUDIO_NATIVE_UP:-$HOME/.cache/fm-audio-native}"
mkdir -p "$up"
unpack() { # name tarball
  [[ -d "$up/$1" ]] && return 0
  mkdir -p "$up/$1.tmp"
  tar -xzf "$app/.cache/upstream/$2" -C "$up/$1.tmp" --strip-components=1
  if [[ "$1" == 98fmplayer ]]; then
    for p in 98fmplayer-safety.patch 98fmplayer-fmp-safety.patch; do patch -p1 -d "$up/$1.tmp" <"$app/patches/$p" >/dev/null; done  # engines.json's order
  fi
  mv "$up/$1.tmp" "$up/$1"
}
unpack 98fmplayer "$(cd "$app/.cache/upstream" && ls 98fmplayer-*.tar.gz)"
unpack ymfm "$(cd "$app/.cache/upstream" && ls ymfm-*.tar.gz)"
fm="$up/98fmplayer"
ym="$up/ymfm/src"
fmp="$app/fmp"
common="$app/common"
obj="$(mktemp -d "$up/obj.XXXXXX")"
trap 'rm -rf "$obj"' EXIT
cflags=(-O2 -std=gnu11 -DLIBOPNA_ENABLE_LEVELDATA -DFM98_TEST_HOOKS -Wall -Wno-unknown-attributes -fno-fast-math "-I$fm" "-I$fmp" "-I$common" "-I$here" "$@")
xflags=(-O2 -std=c++17 -Wall -ffp-contract=off -fno-fast-math -fno-exceptions -fno-rtti "-I$ym" "-I$common" "$@")
objs=()
for f in "$fmp/wrapper.c" "$common/fm98_common.c" "$here/harness.c" "$fm/common/fmplayer_work_opna.c" "$fm/fmdriver/fmdriver_common.c" "$fm/fmdriver/fmdriver_fmp.c" \
  "$fm/fmdriver/ppz8.c" "$fm/libopna/opna.c" "$fm/libopna/opnafm.c" "$fm/libopna/opnaadpcm.c" "$fm/libopna/opnadrum.c" "$fm/libopna/opnassg.c" \
  "$fm/libopna/opnassg-sinc-c.c" "$fm/libopna/opnatimer.c" "$fm/tonedata/tonedata.c"; do
  o="$obj/$(basename "$f").o"
  gcc "${cflags[@]}" -c "$f" -o "$o" &
  objs+=("$o")
done
# ymfm_host.cpp includes ymfm_opn.cpp itself
for f in "$common/ymfm_host.cpp" "$ym/ymfm_ssg.cpp" "$ym/ymfm_adpcm.cpp"; do
  o="$obj/$(basename "$f").o"
  g++ "${xflags[@]}" -c "$f" -o "$o" &
  objs+=("$o")
done
wait
g++ -O2 "$@" -o "$out" "${objs[@]}" -lm
