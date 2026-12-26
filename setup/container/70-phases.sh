# shellcheck shell=bash
# The jobs of the parallel phase.

support_services_async_job() {
  start_support_services
}

authentik_async_job() {
  configure_authentik
}

sssd_async_job() {
  configure_sssd
}

# The frontend of a production tree is built and published; a dev tree's is
# served by Vite (rag-frontend-dev), which needs pnpm and node_modules (the
# install has to follow the hand-over of the node_modules,
# prepare_dev_frontend).
frontend_async_job() {
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    prepare_dev_frontend
  else
    build_web_apps
  fi
}

# The jobs of the parallel phases, by name.
declare -A CONTAINER_JOBS=(
  [support-services]=support_services_async_job
  [authentik]=authentik_async_job
  [sssd]=sssd_async_job
  [backend]=build_backend
  [code-sandbox]=code_sandbox_async_job
  [frontend]=frontend_async_job
)
# The jobs that build from the tree: in the workers phase for a production
# tree, in the dev phase for the host's tree mounted after it (dev_container).
BUILD_JOBS=(backend frontend)

# Runs the jobs <job>... at once, with the dashboard, until all are done.
run_container_jobs() {
  local rc=0 job
  log "Launching $# parallel container jobs: $*"
  async_prepare_logs
  for job in "$@"; do
    run_async_job "$job" "${CONTAINER_JOBS[$job]}"
  done

  on_exit cleanup_async_view
  trap 'abort_async_jobs; exit 130' INT
  trap 'abort_async_jobs; exit 143' TERM

  if start_tmux_dashboard; then
    :
  else
    start_prefixed_log_viewer
  fi

  wait_async_jobs || rc="$?"
  cleanup_async_view
  off_exit cleanup_async_view
  trap - INT TERM
  return "$rc"
}

run_parallel_setup_phase() {
  local -a jobs=(support-services authentik sssd)
  # Docker, gVisor and run_code's image (nothing when run_code is not installed).
  sandbox_installed && jobs+=(code-sandbox)
  [[ "${DEV_MODE:-false}" == "true" ]] || jobs+=("${BUILD_JOBS[@]}")
  run_container_jobs "${jobs[@]}"
}
