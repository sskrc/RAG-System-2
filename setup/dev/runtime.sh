#!/usr/bin/env bash
# Run in the container by configure_dev_runtime (setup/host/60-dev.sh): the AI worker's venv, pnpm and
# node_modules, the units, Caddy.
# The host pipes it from its own copy (bash -s), never from the mounted tree,
# which the container's uid 1000 can write (SD-93).
set -Eeuo pipefail

# What the tree holds is read and run by the build user, not by root: the tree
# is the host's repository, which the container's uid 1000 can write
# (security-review-fixes-2026-10-10.md SD-93). The user is made in the bootstrap phase
# (ensure_dev_build_user in the container installer); this script has no
# functions of that one, so the one command it needs is written out.
build_user=rag-dev-build
build_home=/var/lib/rag-system/dev/build-home
frontend_user=rag-frontend-dev
id -u "$build_user" >/dev/null 2>&1 || { echo "$build_user がありません (container の installer の bootstrap が作る)" >&2; exit 1; }
id -u "$frontend_user" >/dev/null 2>&1 || { echo "$frontend_user がありません (container の installer の bootstrap が作る)" >&2; exit 1; }
as_build_user() {
  setpriv --reuid="$build_user" --regid="$build_user" --init-groups --no-new-privs -- \
    env -i HOME="$build_home" TMPDIR="$build_home/tmp" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 "$@"
}

mkdir -p /var/lib/rag-system/dev/ai-worker-runtime /var/lib/rag-system/dev/backend-target
# The GPUs are in it too: another GPU can take another list.
req_hash="$(sha256sum \
  /opt/rag-system/apps/ai-worker/requirements.txt \
  /opt/rag-system/apps/ai-worker/requirements-bootstrap.txt \
  /opt/rag-system/apps/ai-worker/install_worker_requirements.py \
  /opt/rag-system/apps/ai-worker/locks/*.txt \
  "$RAG_GPU_FILE" \
  | sha256sum | awk '{print $1}')"
venv=/var/lib/rag-system/dev/ai-worker-venv
marker=/var/lib/rag-system/dev/ai-worker-requirements.sha256
if [[ ! -x "$venv/bin/python" || "$req_hash" != "$(cat "$marker" 2>/dev/null || true)" ]]; then
  # Recreate from scratch: an in-place reinstall keeps stale wheels that
  # already satisfy unpinned requirements (e.g. PyPI torchvision vs +cu126).
  rm -rf "$venv"
  install -d -o "$build_user" -g "$build_user" -m 0755 "$venv"
  as_build_user python3 -m venv "$venv"
  # The venv's own tools from a hashed list, wheels only (SC-72).
  as_build_user "$venv/bin/python" -m pip install --require-hashes --only-binary :all: \
    -r /opt/rag-system/apps/ai-worker/requirements-bootstrap.txt
  as_build_user "$venv/bin/python" /opt/rag-system/apps/ai-worker/install_worker_requirements.py \
    --python "$venv/bin/python" \
    --gpu-file "$RAG_GPU_FILE" \
    --requirements /opt/rag-system/apps/ai-worker/requirements.txt
  printf '%s\n' "$req_hash" >"$marker"
elif [[ "$(stat -c %U "$venv")" != "$build_user" ]]; then
  # A venv an earlier setup made as root, whose wheels were checked against
  # the hashes: it becomes the build user's rather than being fetched again
  # (6 GB), so the next change of the requirements can rebuild it as that user.
  chown -R -h "$build_user:$build_user" "$venv"
fi

pnpm_version="$(as_build_user python3 /opt/rag-system/scripts/setup/frontend_pnpm_version.py)"
if ! command -v pnpm >/dev/null 2>&1 || [[ "$(pnpm --version)" != "$pnpm_version" ]]; then
  # The tarball, checked against package.json's sha512 (install_pinned_pnpm, SC-72).
  pnpm_sha512="$(as_build_user python3 /opt/rag-system/scripts/setup/frontend_pnpm_version.py --sha512)"
  pnpm_dir="$(mktemp -d)"
  (cd "$pnpm_dir" && npm pack --silent "pnpm@${pnpm_version}" >/dev/null)
  if [[ "$(sha512sum "$pnpm_dir/pnpm-${pnpm_version}.tgz" 2>/dev/null | awk '{print $1}')" != "$pnpm_sha512" ]]; then
    echo "pnpm ${pnpm_version} の tarball の sha512 が package.json の packageManager と合いません" >&2
    exit 1
  fi
  npm install -g "$pnpm_dir/pnpm-${pnpm_version}.tgz"
  rm -rf "$pnpm_dir"
fi
# The Vite unit (rag-frontend-dev) installs and serves as its own user and
# never writes the tree as root, so node_modules is handed over to that user
# here, once for each setup. The one place root writes in the tree is the
# directory itself: a symlink or file another user left there goes
# (rm -f does not follow it), the directory is made if it is missing, and
# chown -R -h changes owners without following a link. The pnpm store and home
# are the Vite user's too (the install hard-links node_modules from the store).
node_modules=/opt/rag-system/apps/frontend-web/node_modules
if [[ -L "$node_modules" || -f "$node_modules" ]]; then
  rm -f "$node_modules"
fi
[[ -d "$node_modules" ]] || mkdir "$node_modules"
mkdir -p /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home
chown -R -h "$frontend_user:$frontend_user" "$node_modules" /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home
# The marker of the lock files the install saw moved into Vite's cache.
rm -f /var/lib/rag-system/dev/frontend-pnpm-lock.sha256

  docker rm -f rag-frontend-dev >/dev/null 2>&1 || true
  systemctl daemon-reload
  # shellcheck disable=SC2086 # ユニット名リストは意図的に単語分割する
  systemctl enable ${RAG_DEV_UNITS} ${RAG_AI_UNITS_ENABLED:-} >/dev/null
  systemctl restart rag-convert.socket
  if [[ -n "${RAG_AI_UNITS_DISABLED:-}" ]]; then
    # shellcheck disable=SC2086 # ユニット名リストは意図的に単語分割する
    systemctl disable --now ${RAG_AI_UNITS_DISABLED} >/dev/null 2>&1 || true
  fi
  caddy validate --config /etc/caddy/Caddyfile
  systemctl reload caddy || systemctl restart caddy
