#!/usr/bin/env bash
# The GME engine's sound against its references (fm-music-viewer-f8-2026-11-15.md): for each fixture (and for libgme's own test.nsf, taken out of the pinned
# tarball when it is there), the PCM of
#   - libgme's own path (native/stock.cpp: gme_open_data and gme_play, with libgme's Effects_Buffer; no wrapper), the reference, and
#   - the engine's wrapper built natively (native/harness pcm), which is what the WASM is made from,
# and the differences between them: the classic emulators (AY GBS HES NSF NSFE SAP) are mixed by the wrapper's Voice_Buffer, which sums the
# voices' integrators as Stereo_Buffer sums its three, and agree with libgme's to 1 LSB; a SPC has no buffer of ours and agrees to the byte.
# Only the first 80000 frames (1.8 s) are compared: the engine fades the end of a song (3 s before its length) and libgme's own path does not (the shortest of
# the fixtures is the AY's, 5 s: its fade starts at 2 s).
# It also prints the sha256 of the first second as the WASM's golden test makes it (golden-gme.json): the native and the WASM builds agree.
#
#   scripts/fm-audio/gme-test/reference.sh [WORKDIR]       (the work directory defaults to ~/.cache/fm-audio-native/gme-reference)
# Heavy (two native builds): run it as ~/claude-heavy.sh -- scripts/fm-audio/gme-test/reference.sh
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
here="$root/scripts/fm-audio/gme-test"
work="${1:-$HOME/.cache/fm-audio-native/gme-reference}"
mkdir -p "$work"
"$here/native/build.sh" "$work/harness" -O2 -DNDEBUG
GME_STOCK=1 GME_PATCHES="$(python3 -I - "$root/apps/fm-audio/engines.json" <<'PY'
import json, sys
print(" ".join(p["path"].split("/")[-1] for p in json.load(open(sys.argv[1]))["upstreams"]["gme"]["patches"]))
PY
)" "$here/native/build.sh" "$work/stock" -O2 -DNDEBUG
files=("$here"/fixtures/fuzz-seed.*)
tarball="$(ls "$root"/apps/fm-audio/.cache/upstream/gme-*.tar.gz 2>/dev/null | head -1 || true)"
if [[ -n "$tarball" ]]; then
  tar -xzf "$tarball" -C "$work" --strip-components=1 --wildcards '*/test.nsf' 2>/dev/null || true
  [[ -f "$work/test.nsf" ]] && files+=("$work/test.nsf")
fi
python3 -I - "$work" "${files[@]}" <<'PY'
import array, hashlib, json, subprocess, sys
work, files = sys.argv[1], sys.argv[2:]
bad = 0
for f in files:
    name = f.rsplit("/", 1)[1]
    out = {}
    for tool, args in (("stock", ["--song", f, "--frames", "80000", "--out", work + "/stock.pcm"]), ("harness", ["pcm", "--song", f, "--frames", "80000", "--out", work + "/wrapper.pcm"])):
        subprocess.run([work + "/" + tool, *args], check=True)
    a, b = array.array("h"), array.array("h")
    a.frombytes(open(work + "/stock.pcm", "rb").read())
    b.frombytes(open(work + "/wrapper.pcm", "rb").read())
    assert len(a) == len(b), (len(a), len(b))
    diff = [abs(x - y) for x, y in zip(a, b)]
    worst, count = max(diff), sum(1 for d in diff if d)
    spc = name.endswith(".spc")
    ok = worst == 0 if spc else worst <= 1
    bad += not ok
    first = hashlib.sha256(b[:44100 * 2].tobytes()).hexdigest()
    print(f"{name}: {len(a) // 2} frames, max difference {worst} LSB in {count} of {len(a)} samples {'OK' if ok else 'NG'}  wrapper(1 s) sha256 {first}")
sys.exit(1 if bad else 0)
PY
