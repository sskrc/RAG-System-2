#!/bin/bash
# e2e/build.sh <revision|WORKTREE> <outDir>
# Build the app as it is in a commit (or in the working tree) into <outDir>,
# for serve.mjs. A commit is exported with `git archive` into a temporary
# directory next to node_modules, so the working tree and the index are not
# touched. Runs where node_modules is (the host or the dev container).
set -euo pipefail
REV=${1:?usage: e2e/build.sh <revision|WORKTREE> <outDir>}
OUT=$(realpath -m "${2:?usage: e2e/build.sh <revision|WORKTREE> <outDir>}")
APP=$(cd "$(dirname "$0")/.." && pwd)
# --configLoader runner: the default loader writes into node_modules/.vite-temp,
# which belongs to whoever installed the packages.
build() { (cd "$1" && "$APP/node_modules/.bin/vite" build --configLoader runner --outDir "$OUT" --emptyOutDir --logLevel warn); }
if [ "$REV" = WORKTREE ]; then
  build "$APP"
else
  SRC=$(mktemp -d)
  trap 'rm -rf "$SRC"' EXIT
  REPO=$(git -C "$APP" rev-parse --show-toplevel)
  # deploy/: the CSP the build writes into the page (vite.config.ts).
  git -C "$REPO" archive "$REV" apps/frontend-web deploy | tar -x -C "$SRC"
  ln -s "$APP/node_modules" "$SRC/apps/frontend-web/node_modules"
  build "$SRC/apps/frontend-web"
fi
echo "built $REV into $OUT"
