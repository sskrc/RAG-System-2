# shellcheck shell=bash
# The bootstrap and the workers phases, and main.

bootstrap_container() {
  local repo_unpack_pid

  (run_timed_step "Unpacking repository" unpack_repo) &
  repo_unpack_pid="$!"
  run_timed_step "Installing base packages" install_base_packages
  run_timed_step "Hardening the ImageMagick policy" write_imagemagick_policy
  run_timed_step "Configuring timezone" configure_timezone
  run_timed_step "Preparing CUDA runtime" install_nvidia_cuda_toolkit
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    run_timed_step "Installing Docker" install_docker
  fi
  wait "$repo_unpack_pid"
  # Reads its pinned requirements from the unpacked tree.
  run_timed_step "Installing yt-dlp (pinned, with hashes)" install_yt_dlp
  run_timed_step "Preparing persistent data directories" prepare_data_dirs
  run_timed_step "Keeping a copy of the setup secrets" write_setup_secrets_copy
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    run_timed_step "Writing support services compose" write_support_compose
  fi
}

workers_container() {
  run_timed_step "Running parallel setup phase" run_parallel_setup_phase
  run_timed_step "Writing backend environment" write_backend_env
  run_timed_step "Writing AI worker environment" write_ai_env
  run_timed_step "Writing the other services' environments" write_service_envs
  run_timed_step "Writing the loopback guard" write_loopback_guard_early
  run_timed_step "Writing Caddy configuration" write_caddyfile
  run_timed_step "Configuring Samba" configure_samba
  run_timed_step "Writing systemd services" write_systemd_services
  run_timed_step "Narrowing the services' data directories" secure_data_work_dirs
  run_timed_step "Narrowing the data mount's top directory" secure_data_mount_top
  run_timed_step "Quieting container units" quiet_container_units
}

main() {
  local setup_started_ns
  local phase_label
  setup_started_ns="$(now_ns)"

  case "$INSTALL_PHASE" in
    bootstrap)
      phase_label="Container bootstrap"
      bootstrap_container
      ;;
    workers)
      phase_label="Container worker phase"
      workers_container
      ;;
    all)
      phase_label="Container setup"
      bootstrap_container
      workers_container
      ;;
  esac

  log "$phase_label complete in $(format_duration_ns "$(( $(now_ns) - setup_started_ns ))")"
}
