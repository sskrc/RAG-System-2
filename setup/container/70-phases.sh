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

frontend_async_job() {
  build_frontend
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    install_frontend_toolchain
  fi
}

run_parallel_setup_phase() {
  local rc
  local job_names
  rc=0
  job_names=(
    support-services
    authentik
    sssd
    backend
    frontend
    ai-worker
    realesrgan
    ollama-models
  )

  log "Launching ${#job_names[@]} parallel container jobs: ${job_names[*]}"
  async_prepare_logs
  run_async_job support-services support_services_async_job
  run_async_job authentik authentik_async_job
  run_async_job sssd sssd_async_job
  run_async_job backend build_backend
  run_async_job frontend frontend_async_job
  run_async_job ai-worker install_ai_worker
  run_async_job realesrgan install_realesrgan_native
  run_async_job ollama-models install_ollama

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
