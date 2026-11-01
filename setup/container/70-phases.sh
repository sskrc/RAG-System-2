# shellcheck shell=bash
# The jobs of the parallel phase.

# AI ノード (RAG_NODE_ROLE=ai) には Docker サポートサービス/認証基盤/SSSD が無い。
support_services_async_job() {
  [[ "${RAG_NODE_ROLE:-full}" == "ai" ]] && { log "Skipping support services (AI node)"; return 0; }
  start_support_services
  ensure_code_sandbox_image
}

authentik_async_job() {
  [[ "${RAG_NODE_ROLE:-full}" == "ai" ]] && { log "Skipping Authentik (AI node)"; return 0; }
  configure_authentik
}

sssd_async_job() {
  [[ "${RAG_NODE_ROLE:-full}" == "ai" ]] && { log "Skipping SSSD (AI node)"; return 0; }
  configure_sssd
}

# The web apps of a production tree are built and published (the frontend, and
# AI-Router's admin screen); a dev tree's frontend is served by Vite
# (rag-frontend-dev), which needs pnpm and node_modules, and its admin screen is
# built by the Vite user (the install has to follow the hand-over of the
# node_modules, prepare_dev_frontend).
frontend_async_job() {
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    prepare_dev_frontend
    build_ai_router_admin_dev
  else
    build_web_apps
  fi
}

# The jobs of the parallel phases, by name.
declare -A CONTAINER_JOBS=(
  [support-services]=support_services_async_job
  [authentik]=authentik_async_job
  [sssd]=sssd_async_job
  [realesrgan]=install_realesrgan_native
  [ollama-models]=install_ollama
  [backend]=build_backend
  [frontend]=frontend_async_job
  [ai-worker]=install_ai_worker
)
# The jobs that build from the tree: in the workers phase for a production
# tree, in the dev phase for the host's tree mounted after it (dev_container).
BUILD_JOBS=(backend frontend ai-worker)

# Runs the jobs <job>... at once, with the dashboard, until all are done.
run_container_jobs() {
  local rc=0 job
  log "Launching $# parallel container jobs: $*"
  async_prepare_logs
  for job in "$@"; do
    run_async_job "$job" "${CONTAINER_JOBS[$job]}"
  done

  trap cleanup_async_view EXIT
  trap 'abort_async_jobs; exit 130' INT
  trap 'abort_async_jobs; exit 143' TERM

  if start_tmux_dashboard; then
    :
  else
    start_prefixed_log_viewer
  fi

  wait_async_jobs || rc="$?"
  cleanup_async_view
  trap - EXIT INT TERM
  return "$rc"
}

run_parallel_setup_phase() {
  local -a jobs=(support-services authentik sssd realesrgan ollama-models)
  [[ "${DEV_MODE:-false}" == "true" ]] || jobs+=("${BUILD_JOBS[@]}")
  run_container_jobs "${jobs[@]}"
}
