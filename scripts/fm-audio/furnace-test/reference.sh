#!/usr/bin/env bash
# The reference of the WASM's sound (fm-music-viewer-f10-2026-11-20.md): the native Furnace's own command line player writes each fixture to a WAV
# (`furnace -output x.wav -loops 0 module`), and compare-native.mjs holds the WASM's PCM to it. Not part of CI: it builds the native Furnace.
#
#   scripts/fm-audio/furnace-test/reference.sh [WORKDIR]       (default ~/.cache/fm-audio-native/furnace-reference)
#   FM_AUDIO_FURNACE_DIR=<a bundle's engines/furnace>   the build to compare
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="${1:-$HOME/.cache/fm-audio-native/furnace-reference}"
mkdir -p "$work/wav"
[[ -x "$work/furnace" ]] || "$here/native/build.sh" "$work"
for module in genesis.fur genesis.dmf genesis-nes.fur genesis-nes-pcspkr.fur; do
  "$work/furnace" -output "$work/wav/$module.wav" -loops 0 "$here/fixtures/$module" >/dev/null 2>&1
done
node "$here/compare-native.mjs" "$work/wav"
