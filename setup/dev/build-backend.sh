#!/usr/bin/env bash
# Run in the container by build_dev_backend (setup/host/60-dev.sh): cargo, as the build user.
# The host pipes it from its own copy (bash -s), never from the mounted tree,
# which the container's uid 1000 can write (SD-93).
set -Eeuo pipefail
build_user=rag-dev-build
build_home=/var/lib/rag-system/dev/build-home
target=/var/lib/rag-system/dev/backend-target
toolchain=/var/lib/rag-system/dev/rust-toolchain
id -u "$build_user" >/dev/null 2>&1 || { echo "$build_user がありません (container の installer の bootstrap が作る)" >&2; exit 1; }
# shellcheck disable=SC1091
source "$HOME/.cargo/env" 2>/dev/null || true
sysroot="$(rustc --print sysroot)"
stamp="$(rustc -vV | sha256sum | awk '{print $1}')"
if [[ "$(cat "$toolchain/.stamp" 2>/dev/null || true)" != "$stamp" ]]; then
  rm -rf "$toolchain"
  cp -al "$sysroot" "$toolchain" 2>/dev/null || { rm -rf "$toolchain"; cp -a "$sysroot" "$toolchain"; }
  printf '%s\n' "$stamp" >"$toolchain/.stamp"
fi
mkdir -p "$target"
# What a root build left in the target (a cargo run by hand) is the user's again.
if [[ -n "$(find "$target" ! -user "$build_user" -print -quit)" ]]; then
  chown -R -h "$build_user:$build_user" "$target"
fi
cd /opt/rag-system/apps/backend-rs
setpriv --reuid="$build_user" --regid="$build_user" --init-groups --no-new-privs -- \
  env -i HOME="$build_home" TMPDIR="$build_home/tmp" LANG=C.UTF-8 \
    PATH="$toolchain/bin:/usr/local/bin:/usr/bin:/bin" \
    CARGO_HOME="$build_home/cargo" CARGO_TARGET_DIR="$target" \
    cargo build --release --bins --locked
