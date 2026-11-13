#!/usr/bin/env bash
# The commit the backend is built from, for the version it reports
# (build-version-2026-10-29.md), as the lines build.rs reads:
#   RAG_BUILD_COMMIT=<the commit, 40 hex digits>
#   RAG_BUILD_COMMITTED_AT=<when it was committed, RFC 3339>
#   RAG_BUILD_DIRTY=<1 when the backend's sources differ from it, else 0>
# build.rs runs this on a tree with git (dev, CI, a cargo run by hand). The
# container's tree has no git, so the host writes the lines into the archive
# it sends (setup/host/50-payload.sh) and the build passes them on.
#
#   scripts/build-info.sh           the lines
#   scripts/build-info.sh --watch   the files that change them, one per line
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# What the backend is built from: its two crates (AI-Router's and the chat's
# crates are their Releases', vendor/, and change with
# ai-router-assets.manifest.json and ai-chat-assets.manifest.json), and
# the files their production code includes from outside them (common/build_version.rs holds
# the include_str!s to this list).
sources=(
  apps/backend-rs
  deploy/content-security-policies.env
  setup/constants.json
)

# The build may run as another user than the tree's owner (root or the
# setup's build user in the dev container), which git refuses without
# safe.directory. The tree is shared, so a read takes no lock on the index.
git_() { git -C "$root" -c safe.directory="$root" --no-optional-locks "$@"; }

if [[ "${1:-}" == --watch ]]; then
  for name in HEAD packed-refs; do
    path="$(git_ rev-parse --path-format=absolute --git-path "$name")"
    [[ -e "$path" ]] && printf '%s\n' "$path"
  done
  if ref="$(git_ symbolic-ref -q HEAD)"; then
    path="$(git_ rev-parse --path-format=absolute --git-path "$ref")"
    # A packed ref has no file of its own; its folder sees it come back loose.
    [[ -e "$path" ]] || path="${path%/*}"
    printf '%s\n' "$path"
  fi
  # Each entry git tracks at the crates' top (not target/, which the build
  # writes), and the files outside. A path that does not exist would make
  # cargo run build.rs on every build, so only these are named.
  git_ ls-files -- "${sources[@]}" | cut -d/ -f1-3 | sort -u | sed "s|^|$root/|"
  exit 0
fi

dirty=0
# An untracked file is compiled in only through a tracked one that names it,
# which is then changed too.
[[ -z "$(git_ status --porcelain --untracked-files=no -- "${sources[@]}")" ]] || dirty=1
printf 'RAG_BUILD_COMMIT=%s\n' "$(git_ rev-parse --verify HEAD)"
printf 'RAG_BUILD_COMMITTED_AT=%s\n' "$(git_ show -s --format=%cI HEAD)"
printf 'RAG_BUILD_DIRTY=%s\n' "$dirty"
