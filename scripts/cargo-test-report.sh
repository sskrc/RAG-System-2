#!/usr/bin/env bash
# Runs `cargo test` with the given arguments, then says which tests did not
# run all the way because something they need is not here (no root, a tool
# that is not installed). libtest counts those as passed.
#
# Usage (in apps/backend-rs): ../../scripts/cargo-test-report.sh --workspace --lib --locked
# Exits as cargo does; a skipped test is reported, not a failure.
set -uo pipefail

log="$(mktemp)"
trap 'rm -f "$log"' EXIT
cargo test "$@" 2>&1 | tee "$log"
rc="${PIPESTATUS[0]}"

# `skipped: <test>: <reason>`, one line each (rag-core converter::skipped).
skips="$(sed -n 's/^skipped: //p' "$log" | sort -u)"
if [[ -z "$skips" ]]; then
  printf '\nskipped tests: 0\n'
else
  tests="$(printf '%s\n' "$skips" | sed 's/: .*//' | sort -u | wc -l)"
  printf '\nskipped tests: %s (counted as passed above)\n%s\n' "$tests" "$skips"
fi
exit "$rc"
