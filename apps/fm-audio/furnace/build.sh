#!/usr/bin/env bash
# Builds the Furnace engine: Furnace's own engine (DivEngine: the chips' emulators, the song player, the .fur and .dmf readers) behind wrapper.cpp. It runs
# inside the pinned emsdk container (scripts/fm-audio/build-in-container.sh), which hands it:
#   UPSTREAMS_DIR  the verified, unpacked and patched upstream sources, one directory each
#   OUT            where the outputs go
#   FM_AUDIO_COMMON_FLAGS  the flags every engine shares (engines.json "toolchain.flags")
# What is built is Furnace's CMake project with no GUI (BUILD_GUI=OFF: "only a headless player"), no SDL, no MIDI, no audio output, no Ogg/MPEG and no locale (the engine's own libsndfile, vendored, is built: its sample-file player needs it): CMake compiles every source of the engine, and this script links those objects, but not main.cpp and the command line, with the
# wrapper. The four sources of Furnace that are submodules (the tarball has them empty) are the upstreams fmt, adpcm, json and ym2414-lle.
# Furnace's own start-up makes a thread for its log file; a WASM without pthreads cannot make one: furnace-wasm.patch leaves that one out. Every other thread of the engine
# is made on a path the viewer does not call (the audio export, the file player of a sample, the work pool of the render, which has no threads unless the setting renderPoolThreads says so): fm-music-viewer-f10-2026-11-20.md.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${UPSTREAMS_DIR:?}" "${OUT:?}" "${FM_AUDIO_COMMON_FLAGS:?}"
up="$UPSTREAMS_DIR/furnace"
mkdir -p "$OUT"
for pair in fmt:fmt adpcm:adpcm json:json ym2414-lle:YM2414-LLE; do
  rm -rf "$up/extern/${pair#*:}"
  cp -a "$UPSTREAMS_DIR/${pair%%:*}" "$up/extern/${pair#*:}"
done
# A fixed directory name: the compiler writes paths into its output, and a build that names a new directory each time is not the same bytes twice.
build="${FM_AUDIO_FURNACE_BUILD:-/tmp/fm-audio-work/furnace-build}"
# (FM_AUDIO_FURNACE_KEEP=1 keeps the objects between runs: for a person changing the wrapper, not for the build the bundle is made by)
[ -n "${FM_AUDIO_FURNACE_KEEP:-}" ] || rm -rf "$build"
mkdir -p "$build"
cd "$build"
# The engine needs C++ exceptions (its loaders throw and catch at the end of a file) and run-time type information: the common flags turn both off, and these
# come after them. WebAssembly exceptions: no JavaScript glue on each call.
engine_flags="-fwasm-exceptions -frtti"
# shellcheck disable=SC2086
emcmake cmake -S "$up" -B "$build" -DCMAKE_BUILD_TYPE=Release "-DCMAKE_C_FLAGS=$engine_flags" "-DCMAKE_CXX_FLAGS=$engine_flags" \
  -DBUILD_GUI=OFF -DUSE_SDL2=OFF -DUSE_SNDFILE=ON -DUSE_RTMIDI=OFF -DWITH_PORTAUDIO=OFF -DWITH_JACK=OFF -DUSE_BACKWARD=OFF -DWITH_OGG=OFF -DWITH_MPEG=OFF \
  -DWITH_LOCALE=OFF -DUSE_FREETYPE=OFF -DWITH_DEMOS=OFF -DWITH_INSTRUMENTS=OFF -DWITH_WAVETABLES=OFF > "$build/cmake.log" 2>&1 || { tail -30 "$build/cmake.log"; exit 1; }
# The executable's own link needs flags this script does not give it (it is not wanted): the objects are what is wanted.
emmake make -j"${FM_AUDIO_JOBS:-4}" -k furnace > "$build/make.log" 2>&1 || true
rsp="$build/CMakeFiles/furnace.dir/objects1.rsp"
[ -s "$rsp" ] || { echo "no object list" >&2; exit 1; }
tr ' ' '\n' < "$rsp" | grep -v -e '^$' -e '/src/main.cpp.o$' -e '/src/cli/cli.cpp.o$' > "$build/objects.txt"
while read -r obj; do
  [ -s "$build/$obj" ] || { echo "missing object $obj" >&2; grep -B2 -A8 "error" "$build/make.log" | head -60 >&2; exit 1; }
done < "$build/objects.txt"
# the locale directory (a quoted string in the definitions) is not used: no locale
defs="$(sed -n 's/^CXX_DEFINES = //p' "$build/CMakeFiles/furnace.dir/flags.make" | sed 's/-DLOCALE_DIR=[^ ]*//')"
# shellcheck disable=SC2086
em++ $FM_AUDIO_COMMON_FLAGS $engine_flags -fexceptions -O2 -DNDEBUG -std=c++14 $defs "@$build/CMakeFiles/furnace.dir/includes_CXX.rsp" -I"$up/src" -c "$here/wrapper.cpp" -o "$build/wrapper.o"
# The memory: Furnace's chips allocate their own buffers (a megabyte or two each), and a module may name dozens of chips; with no memory left the engine's
# allocation throws and the wrapper answers an error. The stack: the loaders keep large arrays on it (the default 256 KiB overflows in a module's load).
# shellcheck disable=SC2086
em++ $FM_AUDIO_COMMON_FLAGS $engine_flags "@$build/objects.txt" "$build/wrapper.o" "@$build/CMakeFiles/furnace.dir/linklibs.rsp" \
  -sSTACK_SIZE=8388608 -sINITIAL_MEMORY=33554432 -sMAXIMUM_MEMORY=536870912 \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAP32,HEAPU32 \
  -sABORTING_MALLOC=0 \
  -o "$OUT/furnace.mjs"
[ -n "${FM_AUDIO_FURNACE_KEEP:-}" ] || rm -rf "$build"
