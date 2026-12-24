#!/usr/bin/env bash
# Builds the references of the register-log engine's chips (native/ref.cpp) from the pinned upstreams and writes their sound, for reference.py to compare with the engine's:
#   emu76489 and emu2149 (the pinned commits of engines.json: test only, not in the engine) for the two PSGs; Nuked-OPN2 (LGPL-2.1-or-later, the commit below: test
#   only, fetched with its sha256 checked) and ymfm for the YM2612.
#   scripts/fm-audio/vgm-test/reference.sh OUT_DIR
set -euo pipefail
out="${1:?usage: reference.sh OUT_DIR}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
app="$root/apps/fm-audio"
up="${FM_AUDIO_NATIVE_UP:-$HOME/.cache/fm-audio-native}"
mkdir -p "$up" "$out"
nuked_commit=335747d78cb0abbc3b55b004e62dad9763140115
nuked_sha=99d68a8c0d9fd456ac71158358a3aa0a96e2669384530203e71a6c6fc26f7ff0
if [[ ! -d "$up/nuked-opn2-$nuked_commit" ]]; then
  curl -sfL "https://github.com/nukeykt/Nuked-OPN2/archive/$nuked_commit.tar.gz" -o "$up/nuked-opn2.tgz"
  echo "$nuked_sha  $up/nuked-opn2.tgz" | sha256sum --check --strict -
  mkdir -p "$up/nuked-opn2-$nuked_commit.tmp"
  tar -xzf "$up/nuked-opn2.tgz" -C "$up/nuked-opn2-$nuked_commit.tmp" --strip-components=1
  mv "$up/nuked-opn2-$nuked_commit.tmp" "$up/nuked-opn2-$nuked_commit"
fi
unpack() { # id -> directory
  local tarballs=("$app"/.cache/upstream/"$1"-*.tar.gz)
  local tarball="${tarballs[0]}" d
  d="$up/$1-$(basename "$tarball" .tar.gz | sed 's/.*-//')"
  if [[ ! -d "$d" ]]; then mkdir -p "$d.tmp"; tar -xzf "$tarball" -C "$d.tmp" --strip-components=1; mv "$d.tmp" "$d"; fi
  echo "$d"
}
sn="$(unpack emu76489)"; ay="$(unpack emu2149)"; ymfm="$(unpack ymfm)/src"
obj="$(mktemp -d "$up/ref.XXXXXX")"
trap 'rm -rf "$obj"' EXIT
here="$root/scripts/fm-audio/vgm-test/native"
gcc -O1 -c "$sn/emu76489.c" -o "$obj/sn.o" -I"$sn"
gcc -O1 -c "$ay/emu2149.c" -o "$obj/ay.o" -I"$ay"
gcc -O1 -c "$up/nuked-opn2-$nuked_commit/ym3438.c" -o "$obj/nuked.o"
g++ -O1 -std=c++17 -I"$sn" -I"$ay" -I"$up/nuked-opn2-$nuked_commit" -I"$ymfm" -c "$here/ref.cpp" -o "$obj/ref.o"
objs=("$obj/sn.o" "$obj/ay.o" "$obj/nuked.o" "$obj/ref.o")
for f in ymfm_opn ymfm_adpcm ymfm_ssg; do g++ -O1 -std=c++17 -I"$ymfm" -c "$ymfm/$f.cpp" -o "$obj/$f.o"; objs+=("$obj/$f.o"); done
g++ -o "$obj/ref" "${objs[@]}" -lm
"$obj/ref" sn "$out/sn.raw"
"$obj/ref" ay "$out/ay.raw"
"$obj/ref" opn2 "$out/opn2-nuked.raw" "$out/opn2-ymfm.raw"
