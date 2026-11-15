#!/usr/bin/env bash
# Builds the SysEx voice engine: msfa (Google's DX7 engine: the modules of the voice, the envelopes, the six-operator core, the tables and the
# patch unpacking; patches/msfa-safety.patch) and ymfm's OPZ (the YM2414 of the DX11 and TX81Z), behind wrapper.cpp
# (fm-music-viewer-f14a-2026-11-15.md). It runs inside the pinned emsdk container (scripts/fm-audio/build-in-container.sh), which hands it:
#   UPSTREAMS_DIR  the verified, unpacked and patched upstream sources, one directory each
#   OUT            where the outputs go
#   FM_AUDIO_COMMON_FLAGS  the flags every engine shares (engines.json "toolchain.flags")
# What is built, and what is left out (msfa's player glue for Android and the desktop, its audio and file output, its filters, the ring buffer
# and the MIDI-handling SynthUnit, the lab and the tests), is the list below.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${UPSTREAMS_DIR:?}" "${OUT:?}" "${FM_AUDIO_COMMON_FLAGS:?}"
msfa="$UPSTREAMS_DIR/msfa/app/src/main/jni"
ymfm="$UPSTREAMS_DIR/ymfm/src"
mkdir -p "$OUT"
sources=(
  "$here/wrapper.cpp"
  "$msfa/dx7note.cc"
  "$msfa/env.cc"
  "$msfa/exp2.cc"
  "$msfa/fm_core.cc"
  "$msfa/fm_op_kernel.cc"
  "$msfa/freqlut.cc"
  "$msfa/lfo.cc"
  "$msfa/patch.cc"
  "$msfa/pitchenv.cc"
  "$msfa/sin.cc"
  "$ymfm/ymfm_opz.cpp"
)
# msfa's fixed-point code wraps its 32-bit sums on purpose (phases, the Q24 levels): -fwrapv says so to the compiler, and to the native build the tests
# compare this one against (scripts/fm-audio/syx-test/native), so that both do what the C of the source says.
# The memory: the notes (16 of msfa's, a few KB each) and the chip are static, so a call never allocates; the page's buffers are fm98_alloc's.
objdir=/tmp/fm-audio-work/syx-obj
rm -rf "$objdir"
mkdir -p "$objdir"
objects=()
# shellcheck disable=SC2086 # the common flags are a list
for src in "${sources[@]}"; do
  obj="$objdir/$(basename "$(dirname "$src")")-$(basename "$src").o"
  em++ $FM_AUDIO_COMMON_FLAGS -Wno-unused-command-line-argument -std=c++14 -fwrapv -include stddef.h -w -I"$msfa" -I"$ymfm" -c "$src" -o "$obj"
  objects+=("$obj")
done
# shellcheck disable=SC2086
em++ $FM_AUDIO_COMMON_FLAGS "${objects[@]}" \
  -sEXPORTED_FUNCTIONS=_fm98_syx_layout,_fm98_alloc,_fm98_free,_fm98_syx_start,_fm98_syx_set_voice,_fm98_syx_note_on,_fm98_syx_note_off,_fm98_syx_all_off,_fm98_syx_render,_fm98_syx_state \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAPU32 \
  -sABORTING_MALLOC=0 \
  -o "$OUT/syx.mjs"
rm -rf "$objdir"
