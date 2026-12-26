# shellcheck shell=bash
# The bootstrap and the workers phases, and main.

# The unpacking runs beside the packages. A bootstrap that ends before it does not
# leave it waiting for an archive: the next setup's would be unpacked by both.
REPO_UNPACK_PID=""

# shellcheck disable=SC2329 # an EXIT hook of bootstrap_container
stop_unpacking() {
  kill_process_tree "$REPO_UNPACK_PID"
}

bootstrap_container() {
  (run_timed_step "Unpacking repository" unpack_repo) &
  REPO_UNPACK_PID="$!"
  on_exit stop_unpacking
  run_timed_step "Installing base packages" install_base_packages
  run_timed_step "Hardening the ImageMagick policy" write_imagemagick_policy
  run_timed_step "Configuring timezone" configure_timezone
  run_timed_step "Installing Docker" install_docker
  run_timed_step "Installing gVisor (run_code)" install_gvisor
  run_timed_step "Installing the chat's browser (Chromium, pinned)" install_browser
  wait "$REPO_UNPACK_PID"
  off_exit stop_unpacking
  # Reads its pinned requirements from the unpacked tree.
  run_timed_step "Installing yt-dlp (pinned, with hashes)" install_yt_dlp
  run_timed_step "Preparing persistent data directories" prepare_data_dirs
  run_timed_step "Keeping a copy of the setup secrets" write_setup_secrets_copy
  run_timed_step "Writing support services compose" write_support_compose
}

workers_container() {
  run_timed_step "Unpacking the web assets" unpack_assets
  run_timed_step "Running parallel setup phase" run_parallel_setup_phase
  run_timed_step "Writing backend environment" write_backend_env
  run_timed_step "Writing the index worker's environment" write_service_envs
  run_timed_step "Writing the loopback guard" write_loopback_guard_early
  run_timed_step "Writing Caddy configuration" install_caddy_config
  run_timed_step "Configuring Samba" configure_samba
  run_timed_step "Writing systemd services" write_systemd_services
  run_timed_step "Narrowing the services' data directories" secure_data_work_dirs
  run_timed_step "Narrowing the data mount's top directory" secure_data_mount_top
  run_timed_step "Quieting container units" quiet_container_units
}

# A dev setup's last phase, after the host mounted its tree in place of the
# payload's: the builds (as the build user, BUILD_JOBS), then the units.
dev_container() {
  run_timed_step "Building from the mounted tree" run_container_jobs "${BUILD_JOBS[@]}"
  run_timed_step "Starting the units" start_app_units
}

install_caddy_config() {
  write_caddyfile
  reload_caddy
}

# Every configuration file the setup writes from the settings, and nothing
# else: no package, no build, no service touched. The install writes the same
# files, step by step; this is what apply_config writes again and what
# `./async-setup.sh render` writes under a directory of its own.
render_config() {
  write_imagemagick_policy
  write_support_compose
  write_sssd_conf
  write_backend_env
  write_service_envs
  write_tmpfiles_conf
  write_caddyfile
  write_samba_conf
  write_app_units
  write_loopback_guard require
}

# The files render_config may write, with their sha256, one per line.
config_checksums() {
  local -a paths=(/etc/rag-system /etc/caddy/Caddyfile /etc/sssd/sssd.conf /etc/samba/smb.conf
    /etc/tmpfiles.d/rag-system.conf
    /etc/systemd/system/caddy.service.d)
  local path
  for path in /etc/systemd/system/rag-*; do
    paths+=("$path")
  done
  # A path that is not there (a part that is not installed) is no failure.
  { find "${paths[@]}" -type f -exec sha256sum {} + 2>/dev/null || true; } | sort -k2
}

# What reads <file>, as the action that makes it read the file again:
# "unit <name>", "caddy", "compose", "sssd", "samba", "tmpfiles",
# or nothing (read at every use). Argument: <file>.
config_reader() {
  local file="$1" unit
  case "$file" in
    /etc/rag-system/backend.env) printf 'unit rag-backend\n' ;;
    /etc/rag-system/index-worker.env) printf 'unit rag-index-worker\n' ;;
    /etc/rag-system/loopback-guard/static.nft) printf 'unit rag-loopback-guard\n' ;;
    # run_code's broker (65-code-sandbox.sh) reads its file when it starts.
    /etc/rag-system/sandbox-broker.toml) printf 'unit rag-sandbox-broker.service\n' ;;
    /etc/rag-system/support-services/*) printf 'compose\n' ;;
    /etc/caddy/Caddyfile) printf 'caddy\n' ;;
    /etc/sssd/sssd.conf) printf 'sssd\n' ;;
    /etc/samba/smb.conf) printf 'samba\n' ;;
    /etc/tmpfiles.d/rag-system.conf) printf 'tmpfiles\n' ;;
    /etc/systemd/system/caddy.service.d/*) printf 'unit caddy\n' ;;
    # A converter's run reads its unit when it starts; the socket starts them.
    /etc/systemd/system/rag-convert@.service) printf 'unit rag-convert.socket\n' ;;
    /etc/systemd/system/*.service | /etc/systemd/system/*.socket)
      unit="${file##*/}"
      printf 'unit %s\n' "${unit%.service}"
      ;;
  esac
}

# The files apply_config wrote and not every reader has read again: kept
# until it has restarted them all, so a run that stops half way (a writer that
# dies, a restart that fails) leaves them to the next run, which would
# otherwise find the files as it writes them and restart nothing
# (architecture-review-setup-verify-2026-10-19.md).
APPLY_BEFORE=$RAG_STATE_DIR/apply-config.before
APPLY_PENDING=$RAG_STATE_DIR/apply-config.pending

# The files that differ from the checksums in APPLY_BEFORE, and the pending
# ones, one per line. diff answers 1 when the lists differ, which is the case
# to act on.
config_changes() {
  { { diff "$APPLY_BEFORE" <(config_checksums) || true; } | sed -n 's/^[<>] [0-9a-f]\{64\}  //p'
    cat "$APPLY_PENDING" 2>/dev/null || true; } | sort -u
}

# The changes into APPLY_PENDING (also when the phase is ending: the EXIT trap).
keep_pending() {
  local changed
  changed="$(config_changes)"
  [[ -z "$changed" ]] || printf '%s\n' "$changed" >"$APPLY_PENDING"
}

# The settings again, onto a container that has everything installed: the
# configuration is written again, and what reads a file that changed is
# restarted (or reloaded), the rest left running. What to install is not a
# setting this changes (the host stops before it comes here when an INSTALL_*
# changed). (architecture-review-setup-render-2026-10-18.md)
apply_config() {
  local changed file action unit units_changed=false
  local -a actions=() units=()
  config_checksums >"$APPLY_BEFORE"
  trap keep_pending EXIT
  # run_code turned off (AI_CHAT_CODE_SANDBOX true -> false): the broker stops
  # while its units' files are still there; render_config drops them, and a
  # running broker would otherwise be left with no unit file and restarted by name.
  sandbox_installed || stop_sandbox_broker
  render_config
  trap - EXIT
  keep_pending
  changed="$(cat "$APPLY_PENDING" 2>/dev/null || true)"
  if [[ -z "$changed" ]]; then
    log "The configuration is as it was; nothing to restart"
    return 0
  fi
  while read -r file; do
    [[ -n "$file" ]] || continue
    log "Changed: $file"
    [[ "$file" == /etc/systemd/system/* ]] && units_changed=true
    while read -r action; do
      [[ -n "$action" ]] && actions+=("$action")
    done < <(config_reader "$file")
  done <<<"$changed"
  mapfile -t actions < <(printf '%s\n' "${actions[@]}" | sort -u)
  [[ "$units_changed" == "true" ]] && systemctl daemon-reload
  # The guard first, and never stopped: a restart would take the rules away
  # until they are loaded again, and a load that failed would leave none. The
  # reload swaps the tables in one transaction and looks at them after it.
  if [[ " ${actions[*]} " == *" unit rag-loopback-guard "* ]]; then
    start_loopback_guard
  fi
  for action in "${actions[@]}"; do
    case "$action" in
      "unit rag-loopback-guard") ;;
      unit\ *)
        unit="${action#unit }"
        # Only what runs here: a unit the settings leave out stays stopped.
        if systemctl is-enabled --quiet "$unit" 2>/dev/null || systemctl is-active --quiet "$unit" 2>/dev/null; then
          units+=("$unit")
        fi
        ;;
      caddy) reload_caddy ;;
      compose) docker compose -p ragstack -f "$SUPPORT_COMPOSE" up -d ;;
      sssd) restart_sssd ;;
      samba)
        if [[ "${FS_SMB_ENABLED:-false}" == "true" ]]; then restart_samba; fi
        ;;
      tmpfiles) systemd-tmpfiles --create /etc/tmpfiles.d/rag-system.conf ;;
    esac
  done
  # The share turned off: smb.conf is left as it was, the service stops.
  [[ "${FS_SMB_ENABLED:-false}" == "true" ]] || systemctl disable --now smbd nmbd >/dev/null 2>&1 || true
  if (( ${#units[@]} > 0 )); then
    log "Restarting: ${units[*]}"
    systemctl restart "${units[@]}"
  fi
  rm -f "$APPLY_PENDING" "$APPLY_BEFORE"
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
    dev)
      phase_label="Dev phase"
      dev_container
      ;;
    config)
      phase_label="Applying the configuration"
      apply_config
      ;;
    render)
      phase_label="Rendering the configuration under $RENDER_ROOT"
      render_config
      ;;
  esac

  log "$phase_label complete in $(format_duration_ns "$(( $(now_ns) - setup_started_ns ))")"
}
