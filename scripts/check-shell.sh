#!/usr/bin/env bash
# shellcheck over the repository's shell scripts (.github/workflows/ci.yml).
# async-setup.sh also holds scripts in quoted heredocs: the container's
# installer (<<'INSTALL') and the dev steps run in the container
# (<<'CONTAINER'). shellcheck sees them as text inside the host's file, so
# they are written out and checked as scripts of their own
# (architecture-review-ci-2026-10-18.md).
#
#   scripts/check-shell.sh            # shellcheck from PATH
#   SHELLCHECK=/path/to/shellcheck scripts/check-shell.sh
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
shellcheck="${SHELLCHECK:-shellcheck}"
cd "$root"

mapfile -t scripts < <(git ls-files '*.sh')
status=0
"$shellcheck" -x "${scripts[@]}" || status=1

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
awk -v dir="$work" '
  /<<'"'"'INSTALL'"'"'$/ { out = dir "/container-install.sh"; next }
  /<<'"'"'CONTAINER'"'"'$/ { out = dir "/dev-step-" (++n) ".sh"; next }
  /^(INSTALL|CONTAINER)$/ { out = ""; next }
  out != "" { print > out }
' async-setup.sh
mapfile -t heredocs < <(find "$work" -name '*.sh' | sort)
(( ${#heredocs[@]} >= 4 )) || { echo "async-setup.sh のヒアドキュメントが見つかりません (${#heredocs[@]} 個)" >&2; exit 1; }
"$shellcheck" -x -s bash "${heredocs[@]}" || status=1

if (( status == 0 )); then
  echo "OK shellcheck: ${#scripts[@]} 個のスクリプトと、async-setup.sh のヒアドキュメント ${#heredocs[@]} 個"
fi
exit "$status"
