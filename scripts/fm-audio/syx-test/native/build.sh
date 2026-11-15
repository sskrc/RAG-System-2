#!/usr/bin/env bash
# Builds the native harness of the SysEx voice engine (harness.cpp, with the engine's own wrapper.cpp) against the pinned upstreams
# (fm-music-viewer-f14a-2026-11-15.md): msfa with its patch, ymfm's OPZ. The upstreams are unpacked on the disk (not /tmp: it may be memory) the first time.
#
#   scripts/fm-audio/syx-test/native/build.sh OUT_DIR [flags]    e.g.  build.sh ~/f14a-work/asan -fsanitize=address,undefined -g -O1
#       OUT_DIR/harness   the engine and the harness
#   FM_AUDIO_SYX_UNPATCHED=1   leave msfa's patch out (the fuzz finds what it fixes)
#
# FM_AUDIO_NATIVE_UP names where the upstreams go (default ~/.cache/fm-audio-native). Heavy with sanitizers: run it as ~/claude-heavy.sh -- <this script>
set -euo pipefail
out="${1:?usage: build.sh OUT_DIR [flags]}"
shift
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
app="$root/apps/fm-audio"
here="$root/scripts/fm-audio/syx-test/native"
up="${FM_AUDIO_NATIVE_UP:-$HOME/.cache/fm-audio-native}"
mkdir -p "$up" "$out"
unpack() { # name patched?
  local dest="$up/$1${2:+-$2}"
  [[ -d "$dest" ]] && return 0
  mkdir -p "$dest.tmp"
  tar -xzf "$(ls "$app"/.cache/upstream/"$1"-*.tar.gz)" -C "$dest.tmp" --strip-components=1
  if [[ "${2:-}" == patched ]]; then patch -p1 -d "$dest.tmp" <"$app/patches/$1-safety.patch" >/dev/null; fi
  mv "$dest.tmp" "$dest"
}
unpack ymfm
if [[ -n "${FM_AUDIO_SYX_UNPATCHED:-}" ]]; then unpack msfa; msfa="$up/msfa"; else unpack msfa patched; msfa="$up/msfa-patched"; fi
jni="$msfa/app/src/main/jni"
modules=(dx7note env exp2 fm_core fm_op_kernel freqlut lfo patch pitchenv sin)
srcs=()
for m in "${modules[@]}"; do srcs+=("$jni/$m.cc"); done
g++ -std=c++14 -fwrapv -include stddef.h -w "$@" "-I$jni" "-I$up/ymfm/src" -o "$out/harness" "$here/harness.cpp" "${srcs[@]}" "$up/ymfm/src/ymfm_opz.cpp"
