#!/usr/bin/env bash
# Runs shellcheck over the repository's shell scripts (.github/workflows/ci.yml,
# architecture-review-ci-2026-10-18.md). The setup is checked as it runs:
# async-setup.sh with the files it sources (setup/lib/, setup/host/), and the
# container's installer as the one file setup/bundle-container.sh makes of
# setup/lib/ and setup/container/ (architecture-review-setup-split-2026-10-18.md).
#
#   scripts/check-shell.sh            # shellcheck from PATH
#   SHELLCHECK=/path/to/shellcheck scripts/check-shell.sh
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
shellcheck="${SHELLCHECK:-shellcheck}"
cd "$root"

# What is sourced or bundled is checked where it is used.
# (A file deleted in the working tree and not yet committed is left out.)
mapfile -t scripts < <(git ls-files --cached --others --exclude-standard '*.sh' | grep -Ev '^setup/(lib|host|container)/' |
  while IFS= read -r file; do [[ -f "$file" ]] && printf '%s\n' "$file"; done)
status=0
"$shellcheck" -x "${scripts[@]}" || status=1

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
setup/bundle-container.sh >"$work/rag-container-install.sh"
"$shellcheck" -x "$work/rag-container-install.sh" || status=1

if (( status == 0 )); then
  echo "OK shellcheck: ${#scripts[@]} 個のスクリプト (async-setup.sh が読むファイルを含む) と、コンテナのインストーラ"
fi
exit "$status"
