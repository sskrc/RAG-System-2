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

PRUNE_PATHS=(
  apps/frontend-web/public/emulatorjs
  apps/frontend-web/public/libs/ruffle
  viwer/dist
  docs/assets/EXIF.gif
)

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
  ( cd "$dest" && git filter-repo --invert-paths "${args[@]}" )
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
