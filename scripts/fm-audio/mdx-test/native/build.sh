#!/usr/bin/env bash
# Builds the native tools of the MDX engine against the pinned upstreams (fm-music-viewer-f6-2026-11-15.md). The upstreams are unpacked on the
# disk (not /tmp: it may be memory) the first time; the engine's own source is built as it is (wrapper.c, opm_dispatch.c, opm_nuked.c).
#
#   scripts/fm-audio/mdx-test/native/build.sh harness OUT [flags]     the engine, patched, with harness.c (pcm, trace, fuzz); flags e.g.
#                                                                     -fsanitize=address,undefined -fno-sanitize=shift-base -g -O1
#   scripts/fm-audio/mdx-test/native/build.sh reference OUT           mdxmini + reference-mixer.patch, with reference.c
#   scripts/fm-audio/mdx-test/native/build.sh opm-tool OUT            Nuked-OPM behind one register trace (opm-compare/opm-tool.c)
#   scripts/fm-audio/mdx-test/native/build.sh opm-compare OUT         the same tool with mdxmini's own YM2151 emulator (src/ym2151.c, read from the pinned tarball's unpacked
#                                                                     tree in the cache, never from the repository, never built into an engine or a bundle) as the other core:
#                                                                     a measurement tool only (opm-compare/compare.py; fm-music-viewer-f6-2026-11-15.md)
#
# FM_AUDIO_NATIVE_UP names where the upstreams go (default ~/.cache/fm-audio-native); FM_AUDIO_MDX_PATCHED names a directory that holds the
# mdxmini to build the harness against, in place of the pinned one with the patch (for the mutation tests of the patch). Heavy with the
# sanitizers: run it as ~/claude-heavy.sh -- <this script>.
set -euo pipefail
what="${1:?usage: build.sh harness|reference|opm-tool|opm-compare OUT [flags]}"
out="${2:?usage: build.sh harness|reference|opm-tool OUT [flags]}"
shift 2
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
app="$root/apps/fm-audio"
here="$root/scripts/fm-audio/mdx-test/native"
up="${FM_AUDIO_NATIVE_UP:-$HOME/.cache/fm-audio-native}"
mkdir -p "$up"
unpack() { # name tarball patch...   (a patched tree is kept under a name that holds the digest of its patches: a changed patch is a new tree)
  local name="${1}-${2%.tar.gz}" tar="$2"   # the name holds the tarball's own name (it has the commit): another upstream's tree of the same name is not taken for it
  shift 2
  for p in "$@"; do name="$name-$(sha256sum "$p" | cut -c1-12)"; done
  UNPACKED="$up/$name"
  [[ -d "$up/$name" ]] && return 0
  mkdir -p "$up/$name.tmp"
  tar -xzf "$app/.cache/upstream/$tar" -C "$up/$name.tmp" --strip-components=1
  for p in "$@"; do patch -p1 -d "$up/$name.tmp" <"$p" >/dev/null; done
  mv "$up/$name.tmp" "$up/$name"
}
mdxtar="$(cd "$app/.cache/upstream" && ls mdxmini-*.tar.gz)"
nukedtar="$(cd "$app/.cache/upstream" && ls nuked-opm-*.tar.gz)"
unpack nuked-opm "$nukedtar"
nuked="$UNPACKED"
obj="$(mktemp -d "$up/obj.XXXXXX")"
trap 'rm -rf "$obj"' EXIT
lib_files=(mdxfile.c mdxmini.c mdxmml_ym2151.c mdx2151.c pcm8.c pdxfile.c)
case "$what" in
  harness)
    if [[ -n "${FM_AUDIO_MDX_PATCHED:-}" ]]; then mdx="$FM_AUDIO_MDX_PATCHED"; else
      unpack mdxmini "$mdxtar" "$app/patches/mdxmini-safety.patch"
      mdx="$UNPACKED"
    fi
    cflags=(-O2 -w -DFM98_TEST_HOOKS "-I$mdx/src" "-I$app/mdx" "-I$nuked" "$@")
    objs=()
    for f in "${lib_files[@]}"; do gcc "${cflags[@]}" -c "$mdx/src/$f" -o "$obj/$f.o" & objs+=("$obj/$f.o"); done
 
    for f in "$app/mdx/wrapper.c" "$app/mdx/opm_glue.c" "$app/mdx/opm_nuked.c" "$nuked/opm.c" "$here/harness.c"; do
      gcc "${cflags[@]}" "-I$here" -c "$f" -o "$obj/$(basename "$f").o" & objs+=("$obj/$(basename "$f").o")
    done
    wait
    gcc -O2 "$@" -o "$out" "${objs[@]}" -lm
    ;;
  reference)
    unpack mdxmini-ref "$mdxtar" "$root/scripts/fm-audio/mdx-test/reference-mixer.patch"
    mdx="$UNPACKED"
    # the library's driver and mixer as pinned (+ the two lines), the YM2151 of the engine: the PCM of this is what the engine's must be
    gcc -O1 -w "-I$mdx/src" "-I$app/mdx" "-I$nuked" "$@" -o "$out" "$here/reference.c" "${lib_files[@]/#/$mdx/src/}" "$app/mdx/opm_glue.c" "$app/mdx/opm_nuked.c" "$nuked/opm.c" -lm
    ;;
  opm-tool)
    gcc -O2 -w "-I$nuked" "-I$app/mdx" "$@" -o "$out" "$root/scripts/fm-audio/mdx-test/opm-compare/opm-tool.c" "$app/mdx/opm_nuked.c" "$nuked/opm.c" -lm
    ;;
  opm-compare)
    unpack mdxmini "$mdxtar"
    mdx="$UNPACKED"
    gcc -O2 -w -DOPM_TOOL_WITH_MAME "-I$mdx/src" "-I$nuked" "-I$app/mdx" "$@" -o "$out" "$root/scripts/fm-audio/mdx-test/opm-compare/opm-tool.c" "$mdx/src/ym2151.c" "$app/mdx/opm_nuked.c" "$nuked/opm.c" -lm
    ;;
  *) echo "usage: build.sh harness|reference|opm-tool|opm-compare OUT [flags]" >&2; exit 2 ;;
esac
