# shellcheck shell=bash
# The dev mode: the host's tree mounted into the container, built and run there
# (the steps it runs in the container are in setup/dev/).

# dev の木から動くユニット。止めるとき (木を付け替える前) も、有効にして起動し
# 直すときもこの一覧を使う (architecture-review-setup-basics-2026-10-18.md。止める一覧に埋め込みのサーバーが無く、
# 起動し直す一覧にはあった)。AI サービスのユニットは ai_service_units の側。
dev_app_units() {
  printf '%s\n' rag-convert.socket rag-llama-embedding rag-backend rag-index-worker rag-frontend-dev
}

# The dev units and the AI services' units stop before the tree is mounted
# again: they run from it.
stop_dev_units() {
  local -a units
  mapfile -t units < <(dev_app_units; ai_service_units)
  lxc exec "$LXD_CONTAINER_NAME" -- systemctl stop "${units[@]}" >/dev/null 2>&1 || true
}

remove_dev_source_mount_if_present() {
  [[ "$DEV_MODE" == "true" ]] || return 0
  if lxc info "$LXD_CONTAINER_NAME" >/dev/null 2>&1; then
    stop_dev_units
    lxc config device remove "$LXD_CONTAINER_NAME" dev-source >/dev/null 2>&1 || true
  fi
}

mount_dev_source() {
  [[ "$DEV_MODE" == "true" ]] || return 0
  local source_dir
  source_dir="$(realpath "$DEV_SOURCE_DIR")"
  [[ -d "$source_dir/apps" ]] || die "DEV_SOURCE_DIR does not look like this repo: $source_dir"

  log "Mounting host source into LXD: $source_dir -> /opt/rag-system"
  stop_dev_units
  lxc config device remove "$LXD_CONTAINER_NAME" dev-source >/dev/null 2>&1 || true
  if ! lxc config device add "$LXD_CONTAINER_NAME" dev-source disk "source=$source_dir" path=/opt/rag-system shift=true >/dev/null 2>&1; then
    log "idmapped source mount failed; retrying without shift=true"
    lxc config device add "$LXD_CONTAINER_NAME" dev-source disk "source=$source_dir" path=/opt/rag-system >/dev/null
  fi
}

configure_dev_runtime() {
  [[ "$DEV_MODE" == "true" ]] || return 0
  log "Configuring dev runtime from mounted source"
  lxc exec "$LXD_CONTAINER_NAME" \
    --env RAG_GPU_FILE="$RAG_GPU_FILE" \
    --env RAG_DEV_UNITS="$(dev_app_units | tr '\n' ' ')" \
    --env RAG_AI_UNITS_ENABLED="$(ai_units_enabled)" \
    --env RAG_AI_UNITS_DISABLED="$(ai_units_disabled)" \
    -- bash -s <"$SCRIPT_DIR/setup/dev/runtime.sh"
}

build_dev_backend() {
  [[ "$DEV_MODE" == "true" ]] || return 0
  log "Building backend from mounted source"
  # cargo runs as the build user, not as root: the build scripts and
  # proc-macros of the crates, and the tree's own cargo configuration, are
  # run by it (security-review-fixes-2026-10-10.md SD-93). The toolchain is root's
  # (rustup in /root, which only root can enter), so what the build needs of it
  # is copied to a directory the user can read: hard links where the disk is
  # the same one, so the copy costs nothing and a later `rustup update` (which
  # puts new files beside the old) leaves it as it was. The cargo home (the
  # crates it fetches) and the target directory are the user's. --locked: a
  # Cargo.lock that is out of date is an error, not a file cargo rewrites in
  # the tree.
  lxc exec "$LXD_CONTAINER_NAME" -- bash -s <"$SCRIPT_DIR/setup/dev/build-backend.sh"
}

run_dev_parallel_phase() {
  [[ "$DEV_MODE" == "true" ]] || return 0

  async_prepare_logs rag-system-dev-setup
  run_async_job dev-runtime configure_dev_runtime
  run_async_job dev-backend build_dev_backend
  wait_async_jobs
}

start_dev_services() {
  [[ "$DEV_MODE" == "true" ]] || return 0
  log "Starting dev services"
  lxc exec "$LXD_CONTAINER_NAME" \
    --env RAG_DEV_UNITS="$(dev_app_units | tr '\n' ' ')" \
    --env RAG_AI_UNITS_ENABLED="$(ai_units_enabled)" \
    --env RAG_AI_UNITS_DISABLED="$(ai_units_disabled)" \
    -- bash -s <"$SCRIPT_DIR/setup/dev/start-services.sh"
}
