#!/usr/bin/env bash
# Builds the GME engine: Game_Music_Emu (libgme) for NSF, NSFE, HES, SPC, GBS, AY and SAP behind wrapper.cpp. It runs inside the
# pinned emsdk container (scripts/fm-audio/build-in-container.sh), which hands it:
#   UPSTREAMS_DIR  the verified, unpacked and patched upstream sources, one directory each
#   OUT            where the outputs go
#   FM_AUDIO_COMMON_FLAGS  the flags every engine shares (engines.json "toolchain.flags")
# What is built is the list below: the classic emulators of the seven types, blargg's SPC, and libgme's common parts. What is left
# out is the other types of libgme (VGM, GYM, KSS: other engines of the viewer play those) and the YM2612 and YM2413 emulators
# only they use (VRC7, a chip of NSF, is played by ext/emu2413).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${UPSTREAMS_DIR:?}" "${OUT:?}" "${FM_AUDIO_COMMON_FLAGS:?}"
up="$UPSTREAMS_DIR/gme"
src="$up/gme"
mkdir -p "$OUT"
cxx_sources=(
  gme Blip_Buffer Classic_Emu Data_Reader Dual_Resampler Effects_Buffer Fir_Resampler Gme_File M3u_Playlist Multi_Buffer Music_Emu
  Ay_Apu Ay_Cpu Ay_Emu
  Gb_Apu Gb_Cpu Gb_Oscs Gbs_Emu
  Hes_Apu Hes_Apu_Adpcm Hes_Cpu Hes_Emu
  Nes_Apu Nes_Cpu Nes_Fme7_Apu Nes_Namco_Apu Nes_Oscs Nes_Vrc6_Apu Nes_Fds_Apu Nes_Vrc7_Apu Nsf_Emu Nsfe_Emu
  Sap_Apu Sap_Cpu Sap_Emu
  Snes_Spc Spc_Cpu Spc_Dsp Spc_Emu Spc_Filter
)
# The compile flags are CMake's for libgme (gme/CMakeLists.txt): -fwrapv (libgme relies on wrapping signed arithmetic: its own comment says
# the lack of it has miscompiled), little endian, no RTTI and no exceptions. GME_TYPE_LIST (blargg_config.h) is the list of types
# libgme knows: the checked-in gme_types.h names all of them, and a type that is not in the build would not link.
# -DNDEBUG: libgme's own asserts say what a valid song cannot do; an assert in a WASM is a trap that would end the module. The
# wrapper bounds what a hostile file can make (the sizes, the length, the calls); the ASan and UBSan fuzz of scripts/fm-audio/gme-test
# says where the file can still reach a wrong index, and gme-safety.patch closes those.
gme_flags=(-fwrapv -DBLARGG_LITTLE_ENDIAN=1 "-DGME_TYPE_LIST=gme_ay_type,gme_gbs_type,gme_hes_type,gme_nsf_type,gme_nsfe_type,gme_sap_type,gme_spc_type" -DNDEBUG)
# A fixed directory name for the objects: the compiler writes paths into its output, and a build that names a new directory each time is
# not the same bytes twice (build-in-container.sh runs us in /tmp/fm-audio-work).
objdir=/tmp/fm-audio-work/gme-obj
rm -rf "$objdir"
mkdir -p "$objdir"
objects=()
# shellcheck disable=SC2086 # the common flags are a list
for name in "${cxx_sources[@]}"; do
  obj="$objdir/$name.o"
  em++ $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -std=c++17 "${gme_flags[@]}" -I"$src" -I"$up" -c "$src/$name.cpp" -o "$obj"
  objects+=("$obj")
done
# shellcheck disable=SC2086
emcc $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -std=gnu11 -fwrapv -DBLARGG_LITTLE_ENDIAN=1 -DNDEBUG -c "$src/ext/emu2413.c" -o "$objdir/emu2413.o"
objects+=("$objdir/emu2413.o")
# shellcheck disable=SC2086
em++ $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -std=c++17 "${gme_flags[@]}" -I"$src" -I"$up" -c "$here/wrapper.cpp" -o "$objdir/wrapper.o"
objects+=("$objdir/wrapper.o")
# The memory: what the engine can hold at most is the pool of the wrapper (12 MiB: the file, a copy of it libgme keeps, and the buffers
# of the call), libgme's emulator (a NES ROM of 4 MiB at the most at 8 KiB of padding, the 64 KiB of RAM of a SPC) and the voice buffers
# (96 Blip_Buffers of about 10 KiB and 1.6 MiB of captured samples): 128 MiB leave room for the allocator. A flag later in the line wins.
# With no memory left, malloc gives a null pointer and libgme answers "Out of memory" (the wrapper answers ERR_NOMEM); the module does not abort.
# shellcheck disable=SC2086
em++ $FM_AUDIO_COMMON_FLAGS "${objects[@]}" \
  -sMAXIMUM_MEMORY=134217728 \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAP32,HEAPU32 \
  -sABORTING_MALLOC=0 \
  -o "$OUT/gme.mjs"
rm -rf "$objdir"
