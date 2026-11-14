#!/usr/bin/env bash
# Runs inside the pinned emsdk container (build.sh): checks the upstream tarballs
# against the plan again, unpacks and patches them, and runs each engine's build.sh.
#   /plan.tsv    upstream <id> <tarball> <sha256> | patch <id> <path> <sha256> | runtime <id> <image path> <sha256> | engine <id> <outputs>
#   /upstream    the tarballs   /src  apps/fm-audio (read-only)   /out  where the outputs go
set -euo pipefail
: "${FM_AUDIO_COMMON_FLAGS:?}"
# A fixed path: the compiler writes source paths into the output (assert messages),
# and a build that names a new directory each time is not the same bytes twice.
work=/tmp/fm-audio-work
mkdir -p "$work/up"

# The root is read-only and the image's entrypoint sets its own EM_CACHE: the
# prebuilt libraries are copied to a cache that can be written (the image's holds
# the sysroot and the symbol lists emcc writes on each link).
export EM_CACHE=/tmp/emscripten-cache
cp -a /emsdk/upstream/emscripten/cache "$EM_CACHE"

# Check before unpacking.
while IFS=$'\t' read -r kind id file sha; do
  [[ "$kind" == upstream ]] || continue
  echo "$sha  /upstream/$file" | sha256sum --check --strict -
  mkdir -p "$work/up/$id"
  tar -xzf "/upstream/$file" -C "$work/up/$id" --strip-components=1 --no-same-owner --no-same-permissions
done </plan.tsv

# The patches, in the order of the plan, each checked against its sha256.
while IFS=$'\t' read -r kind id file sha; do
  [[ "$kind" == patch ]] || continue
  echo "$sha  /src/$file" | sha256sum --check --strict -
  patch -p1 -d "$work/up/$id" <"/src/$file"
done </plan.tsv

# The license texts of Emscripten's own parts (the glue, emmalloc, the libraries) are the ones
# the repository carries: the notices name them.
while IFS=$'\t' read -r kind id file sha; do
  [[ "$kind" == runtime ]] || continue
  echo "$sha  $file" | sha256sum --check --strict -
done </plan.tsv

# Which upstreams an engine needs is its own build.sh's business; they all lie under $work/up.
while IFS=$'\t' read -r kind id _; do
  [[ "$kind" == engine ]] || continue
  echo "== $id"
  # </dev/null: the engine's script must not read what is left of plan.tsv.
  UPSTREAMS_DIR="$work/up" OUT="/out/$id" bash "/src/$id/build.sh" </dev/null
done </plan.tsv

emcc="$(emcc --version | head -1)"
printf '{"emcc": "%s"}\n' "${emcc//\"/}" >/out/build-info.json
