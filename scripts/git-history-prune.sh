#!/usr/bin/env bash
# Rewrite git history to drop the large binary assets that were moved to
# GitHub Releases distribution (scripts/web-assets-dist.sh) but still live in
# old commits, keeping `.git` at ~400MB (docs/problem/remaining.md item 11).
#
# THIS IS A DESTRUCTIVE, REPOSITORY-WIDE OPERATION.
#   * Every commit hash after the oldest touched commit changes.
#   * Every existing clone (e.g. the Pascal machine 192.168.5.4, the LXD
#     dev container bind-mount) must be re-cloned or hard-reset afterwards.
#   * Open PRs / branches based on old hashes must be rebased.
# Pick a moment when nobody else is working on another checkout.
#
# Usage:
#   scripts/git-history-prune.sh analyze            # read-only: sizes per prefix
#   scripts/git-history-prune.sh execute <dir>      # clones origin into <dir>,
#                                                   # rewrites there, prints the
#                                                   # push command (does NOT push)
#
# Requirements: git-filter-repo (apt install git-filter-repo).
set -Eeuo pipefail

# Paths that no longer exist in HEAD at all: dropping them everywhere is safe.
PRUNE_PATHS=(
  apps/frontend-web/public/emulatorjs
  apps/frontend-web/public/libs/ruffle
  viwer/dist
)

# docs/assets/EXIF.gif is different: the file is STILL TRACKED (a 2.9 MB
# re-encode) and docs/frontend-preview.md embeds it. `--invert-paths --path`
# would have deleted it from HEAD too and broken that page, so only the old
# 20 MB blob is stripped, by id. `analyze` prints the ids it would strip.
PRUNE_BLOB_PATHS=(
  docs/assets/EXIF.gif
)
# Blobs at or above this size, under PRUNE_BLOB_PATHS, are stripped. The
# surviving EXIF.gif is 2.9 MB.
PRUNE_BLOB_MIN_BYTES=$((8 * 1024 * 1024))

# Print the blob ids to strip: the oversized historical versions of the files
# in PRUNE_BLOB_PATHS, excluding whatever HEAD points at.
oversized_blob_ids() {
  local repo=${1:-.} path keep
  for path in "${PRUNE_BLOB_PATHS[@]}"; do
    keep=$(git -C "$repo" rev-parse "HEAD:$path" 2>/dev/null || true)
    git -C "$repo" rev-list --objects --all -- "$path" \
      | awk 'NF == 2 { print $1 }' \
      | while read -r id; do
          [ "$id" = "$keep" ] && continue
          [ "$(git -C "$repo" cat-file -t "$id" 2>/dev/null)" = blob ] || continue
          [ "$(git -C "$repo" cat-file -s "$id")" -ge "$PRUNE_BLOB_MIN_BYTES" ] && echo "$id"
        done
  done
}

usage() { sed -n '2,20p' "$0"; exit 1; }

analyze() {
  local repo=${1:-.}
  git -C "$repo" rev-list --objects --all \
    | git -C "$repo" cat-file --batch-check='%(objecttype) %(objectname) %(objectsize) %(rest)' \
    | awk -v prefixes="${PRUNE_PATHS[*]}" '
        BEGIN { n = split(prefixes, p, " ") }
        $1 == "blob" {
          matched = 0
          for (i = 1; i <= n; i++) {
            if (index($4, p[i]) == 1) { size[p[i]] += $3; matched = 1; break }
          }
          if (!matched) other += $3
          total += $3
        }
        END {
          for (i = 1; i <= n; i++) printf "%-45s %8.1f MB\n", p[i], size[p[i]] / 1048576
          printf "%-45s %8.1f MB\n", "(everything else)", other / 1048576
          printf "%-45s %8.1f MB\n", "total blob bytes in history", total / 1048576
        }'
  echo
  echo "Oversized blobs to strip by id (path kept in HEAD):"
  local id bytes
  for id in $(oversized_blob_ids "$repo"); do
    bytes=$(git -C "$repo" cat-file -s "$id")
    awk -v b="$bytes" -v i="$id" 'BEGIN { printf "  %8.1f MB  %s\n", b / 1048576, i }'
  done
  echo
  echo ".git on disk: $(du -sh "$repo/.git" | cut -f1)"
}

execute() {
  local dest=${1:?destination directory required}
  command -v git-filter-repo >/dev/null || { echo "git-filter-repo not installed" >&2; exit 1; }
  [ -e "$dest" ] && { echo "$dest already exists; refusing to overwrite" >&2; exit 1; }
  local origin
  origin=$(git remote get-url origin)
  echo "Cloning $origin into $dest (fresh clone is required by git-filter-repo)..."
  git clone --no-local "$origin" "$dest"
  echo "Before:"; analyze "$dest"
  local args=()
  for p in "${PRUNE_PATHS[@]}"; do args+=(--path "$p"); done
  # Outside $dest: git-filter-repo refuses to run with untracked files around.
  local strip_list
  strip_list=$(mktemp)
  oversized_blob_ids "$dest" > "$strip_list"
  echo "Stripping $(wc -l < "$strip_list") oversized blob(s) by id:"; cat "$strip_list"
  ( cd "$dest" && git filter-repo --invert-paths "${args[@]}" \
      --strip-blobs-with-ids "$strip_list" )
  rm -f "$strip_list"
  ( cd "$dest" && git reflog expire --expire=now --all && git gc --prune=now --aggressive )
  echo "After:"; analyze "$dest"
  cat <<EOF

History rewritten locally in $dest. Nothing has been pushed.
git-filter-repo removed the 'origin' remote on purpose. To publish:

  cd $dest
  git remote add origin $origin
  git push --force --all origin
  git push --force --tags origin

Then on EVERY other checkout: re-clone, or
  git fetch origin && git reset --hard origin/main && git gc --prune=now
The GitHub Releases assets (web-assets-*.tar) are untouched; run
  scripts/web-assets-dist.sh ensure
in the new checkout to restore the distributed files.
EOF
}

case ${1:-} in
  analyze) analyze "${2:-.}" ;;
  execute) execute "${2:-}" ;;
  *) usage ;;
esac
