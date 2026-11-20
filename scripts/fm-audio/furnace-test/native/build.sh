#!/usr/bin/env bash
# Builds the native Furnace of the tests (fm-music-viewer-f10-2026-11-20.md): the command line player (`furnace -output out.wav song.fur`, the reference
# the WASM's PCM is compared with) and the fixture maker (maker.cpp, linked with the engine's objects), from the same pinned sources and the same patch as the WASM.
# The upstreams are unpacked on the disk (not /tmp: it may be memory) the first time.
#
#   scripts/fm-audio/furnace-test/native/build.sh OUT
#     OUT/furnace   the command line player           OUT/maker   the fixture maker
# FM_AUDIO_NATIVE_UP names where the sources go (default ~/.cache/fm-audio-native). Heavy (a full build of the engine): run it as
#   ~/claude-heavy.sh -- <this script>
set -euo pipefail
out="${1:?usage: build.sh OUT}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
app="$root/apps/fm-audio"
here="$root/scripts/fm-audio/furnace-test/native"
up="${FM_AUDIO_NATIVE_UP:-$HOME/.cache/fm-audio-native}"
mkdir -p "$up" "$out"
tag="furnace-$(sha256sum "$app/patches/furnace-wasm.patch" | cut -c1-8)"
cache="$app/.cache/upstream"
if [[ ! -d "$up/$tag" ]]; then
  mkdir -p "$up/$tag.tmp"
  tar -xzf "$cache/$(cd "$cache" && ls furnace-*.tar.gz)" -C "$up/$tag.tmp" --strip-components=1
  for pair in fmt:fmt adpcm:adpcm json:json ym2414-lle:YM2414-LLE; do
    rm -rf "$up/$tag.tmp/extern/${pair#*:}"
    mkdir -p "$up/$tag.tmp/extern/${pair#*:}"
    tar -xzf "$cache/$(cd "$cache" && ls "${pair%%:*}"-*.tar.gz | head -1)" -C "$up/$tag.tmp/extern/${pair#*:}" --strip-components=1
  done
  patch -p1 -d "$up/$tag.tmp" <"$app/patches/furnace-wasm.patch" >/dev/null
  mv "$up/$tag.tmp" "$up/$tag"
fi
src="$up/$tag"
build="$out/build"
mkdir -p "$build"
cmake -S "$src" -B "$build" -DCMAKE_BUILD_TYPE=Release "-DCMAKE_CXX_FLAGS=-include climits -include cstring -include cstdint" -DBUILD_GUI=OFF -DUSE_SDL2=OFF -DUSE_SNDFILE=ON -DUSE_RTMIDI=OFF -DWITH_PORTAUDIO=OFF -DWITH_JACK=OFF \
  -DUSE_BACKWARD=OFF -DWITH_OGG=OFF -DWITH_MPEG=OFF -DWITH_LOCALE=OFF -DUSE_FREETYPE=OFF -DWITH_DEMOS=OFF -DWITH_INSTRUMENTS=OFF -DWITH_WAVETABLES=OFF -DWITH_RENDER_SDL=OFF -DWITH_RENDER_OPENGL=OFF -DWITH_RENDER_OPENGL1=OFF >"$build/cmake.log" 2>&1
make -C "$build" -j"${FM_AUDIO_JOBS:-2}" furnace >"$build/make.log" 2>&1 || { tail -30 "$build/make.log"; exit 1; }
cp "$build/furnace" "$out/furnace"
defs="$(sed -n 's/^CXX_DEFINES = //p' "$build/CMakeFiles/furnace.dir/flags.make" | sed 's/-DLOCALE_DIR=[^ ]*//')"
incs="$(sed -n 's/^CXX_INCLUDES = //p' "$build/CMakeFiles/furnace.dir/flags.make")"
cd "$build"
# shellcheck disable=SC2086
g++ -O1 -std=c++14 -include climits -include cstring -include cstdint $defs $incs -I"$src/src" -c "$here/maker.cpp" -o "$build/maker.o"
# the engine's own link line, with the command line's objects (main.cpp and cli.cpp) left out and the fixture maker put in
python3 -I - "$build" "$out/maker" <<'PY'
import shlex, subprocess, sys
build, target = sys.argv[1], sys.argv[2]
words = shlex.split(open(f"{build}/CMakeFiles/furnace.dir/link.txt").read())
kept = [w for w in words if not w.endswith(("src/main.cpp.o", "src/cli/cli.cpp.o"))]
at = kept.index("-o")
kept[at + 1] = target
kept.insert(at, f"{build}/maker.o")
subprocess.run(kept, cwd=build, check=True)
PY
echo "built $out/furnace and $out/maker"
