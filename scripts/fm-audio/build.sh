#!/usr/bin/env bash
# Builds the WASM engines of the FM music viewer in a pinned Emscripten container
# and puts them, with their notices and their source bundle, where they are served
# and packed (docs/fm-audio.md, fm-music-viewer-f0-2026-11-14.md).
#
#   scripts/fm-audio/build.sh [engine-id ...]      all the engines of apps/fm-audio/engines.json
#
# What it does: 1. fetch the upstream tarballs engines.json pins, checked before use
# (fm_audio.py fetch); 2. run build-in-container.sh in a throwaway `docker run --rm`
# of the pinned emsdk image, with no network, a read-only root, the sources read-only
# and one writable output directory; 3. assemble the bundle
# (apps/frontend-web/public/libs/fm-audio) and the source bundle (apps/fm-audio/sources)
# and check them (fm_audio.py assemble, check).
#
# It is heavy (the first run builds Emscripten's libraries). Run it as
#   flock /tmp/claude-heavy.lock systemd-run --user --scope -q -p MemoryMax=7G -p MemorySwapMax=0 -- scripts/fm-audio/build.sh
# FM_AUDIO_DOCKER=<command> names another docker CLI (podman); FM_AUDIO_JOBS the cores.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tool="$root/scripts/fm-audio/fm_audio.py"
docker="${FM_AUDIO_DOCKER:-docker}"
jobs="${FM_AUDIO_JOBS:-4}"
ids=("$@")

python3 -I "$tool" fetch "${ids[@]}" >/dev/null
image="$(python3 -I - "$root/apps/fm-audio/engines.json" <<'PY'
import json, sys
print(json.load(open(sys.argv[1]))["toolchain"]["image"])
PY
)"
flags="$(python3 -I - "$root/apps/fm-audio/engines.json" <<'PY'
import json, sys
print(" ".join(json.load(open(sys.argv[1]))["toolchain"]["flags"]))
PY
)"
"$docker" image inspect "$image" >/dev/null 2>&1 || "$docker" pull "$image"

work="$(mktemp -d "${TMPDIR:-/tmp}/fm-audio-build.XXXXXX")"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/out"
python3 -I "$tool" plan "${ids[@]}" >"$work/plan.tsv"
# The tarballs the plan names, copied next to it (read-only in the container).
mkdir -p "$work/upstream"
while IFS=$'\t' read -r kind _ tarball _; do
  if [[ "$kind" == upstream ]]; then
    cp "$root/apps/fm-audio/.cache/upstream/$tarball" "$work/upstream/$tarball"
  fi
done <"$work/plan.tsv"

# --network none: nothing is fetched while building; the sources are what was checked.
# The user is ours, so the outputs are not root's.
# The name carries the process id, so that two builds at once do not collide on it.
"$docker" run --rm --name "fm-audio-build-$$" \
  --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 6g --memory-swap 6g --cpus "$jobs" --pids-limit 512 \
  --user "$(id -u):$(id -g)" \
  --tmpfs /tmp:rw,exec,size=2g \
  -e HOME=/tmp \
  -e FM_AUDIO_COMMON_FLAGS="$flags" -e FM_AUDIO_JOBS="$jobs" \
  -v "$root/apps/fm-audio:/src:ro" \
  -v "$work/upstream:/upstream:ro" \
  -v "$work/plan.tsv:/plan.tsv:ro" \
  -v "$root/scripts/fm-audio/build-in-container.sh:/build-in-container.sh:ro" \
  -v "$work/out:/out" \
  "$image" bash /build-in-container.sh

python3 -I "$tool" assemble --build "$work/out" "${ids[@]}"
python3 -I "$tool" check "${ids[@]}"
