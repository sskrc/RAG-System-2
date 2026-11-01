#!/bin/bash
# e2e/build.sh <revision|WORKTREE> <outDir>
# Build the app as it is in a commit (or in the working tree) into <outDir>,
# for serve.mjs. A commit is exported with `git archive` into a temporary
# directory, so the working tree and the index are not touched. The commit's
# files are the pnpm workspace's (the root files, deploy/, and each app that
# has a package.json); node_modules is the working tree's: the root's is linked,
# and each app's links (the packages, which point into the root's; the caches
# and bin shims in it are not needed) are copied, so that links to another app
# point at the temporary directory's own copy. Runs where node_modules is (the
# host or the dev container).
set -euo pipefail
REV=${1:?usage: e2e/build.sh <revision|WORKTREE> <outDir>}
OUT=$(realpath -m "${2:?usage: e2e/build.sh <revision|WORKTREE> <outDir>}")
APP=$(cd "$(dirname "$0")/.." && pwd)
REPO=$(git -C "$APP" rev-parse --show-toplevel)
# --configLoader runner: the default loader writes into node_modules/.vite-temp,
# which belongs to whoever installed the packages.
build() { (cd "$1" && "$APP/node_modules/.bin/vite" build --configLoader runner --outDir "$OUT" --emptyOutDir --logLevel warn); }
if [ "$REV" = WORKTREE ]; then
  build "$APP"
else
  SRC=$(mktemp -d)
  trap 'rm -rf "$SRC"' EXIT
  # The apps of the commit that are workspace packages (pnpm-workspace.yaml:
  # apps/*).
  PACKAGES=$(git -C "$REPO" ls-tree -r --name-only "$REV" -- apps | sed -n 's|^\(apps/[^/]*\)/package\.json$|\1|p')
  # deploy/: the CSP the build writes into the page (vite.config.ts).
  # pnpm-lock.yaml: the build's cache key (vite.config.ts) reads it.
  # shellcheck disable=SC2086
  git -C "$REPO" archive "$REV" package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc deploy $PACKAGES | tar -x -C "$SRC"
  ln -s "$REPO/node_modules" "$SRC/node_modules"
  for package in $PACKAGES; do
    mkdir "$SRC/$package/node_modules"
    # A package is a link (a scope's packages are one level down). A package
    # with no dependency (apps/ai-types before its first install) has no
    # node_modules to copy.
    [ -d "$REPO/$package/node_modules" ] || continue
    (cd "$REPO/$package/node_modules" && find . -mindepth 1 -maxdepth 2 -name '.*' -prune -o -type l -print0 |
      xargs -0 -r cp -a --parents -t "$SRC/$package/node_modules")
  done
  build "$SRC/apps/frontend-web"
fi
echo "built $REV into $OUT"
