# shellcheck shell=bash
# The setup's other entries (architecture-review-setup-render-2026-10-18.md):
#   render <dir>   the configuration the container would get, written under
#                  <dir> on this host, with no LXD (to read it, and for tests)
#   apply-config   the settings again onto the container: the configuration is
#                  written again and what reads a changed file is restarted

# The secrets of a render: the host's copy of the generated ones where there
# is one (load_config_file read it), else stand-ins. A render asks no
# container, and nothing it writes is loaded.
render_secrets() {
  local name
  while read -r name; do
    [[ -n "${!name:-}" ]] || printf -v "$name" '%s' "rendered-${name,,}"
  done < <(settings_secret_names)
  RAG_SECRET_NAMES="$(settings_secret_names | tr '\n' ' ')"
  RAG_SECRET_NAMES="${RAG_SECRET_NAMES% }"
}

# The container's installer, run here with --phase render.
render_config_under() {  # <directory>
  local root="$1" envfile bundle rc=0
  envfile="$(mktemp)"
  bundle="$(mktemp)"
  write_settings_env "$envfile"
  "$SCRIPT_DIR/setup/bundle-container.sh" >"$bundle"
  RAG_SETTINGS_ENV="$envfile" RAG_TREE="$SCRIPT_DIR" bash "$bundle" --phase render --root "$root" || rc=$?
  rm -f "$envfile" "$bundle"
  return "$rc"
}

cmd_render() {  # <directory>
  local root="${1:-}"
  [[ -n "$root" ]] || die "使い方: ./async-setup.sh render <ディレクトリ> [--dev] [設定ファイル]"
  [[ -f "$CONFIG_FILE" ]] || die "設定ファイルがありません: $CONFIG_FILE"
  mkdir -p "$root"
  root="$(cd "$root" && pwd)"
  # As main runs them: the steps are written for a caller with errexit off.
  run_timed_step "Loading configuration" source_config || exit 1
  render_secrets
  run_timed_step "Rendering the configuration" render_config_under "$root" || die "設定を書き出せませんでした"
  log "Rendered the configuration under $root (the uids, Docker networks and missing secrets are stand-ins)"
}

# The settings that decide what is installed, as the settings env file writes
# them: an install, not a configuration.
install_setting_lines() {  # <settings env file>
  grep -E '^(INSTALL_[A-Z0-9_]+|DEV_MODE)=' "$1" | sort || true
}

# A setting's value in the settings env file (written with ${name@Q}), unquoted
# and lowercased; empty when the file does not name it.
setting_value_in() {  # <settings env file> <name>
  local line
  line="$(grep -E "^$2=" "$1" | tail -n 1)" || true
  line="${line#*=}"
  line="${line#\'}"
  line="${line%\'}"
  printf '%s' "${line,,}"
}

cmd_apply_config() {
  local new old changed dev_flag=""
  [[ -f "$CONFIG_FILE" ]] || die "設定ファイルがありません: $CONFIG_FILE"
  require_tools
  run_timed_step "Loading configuration" source_config || exit 1
  # DEV_MODE is always set (true or false), so the flag is shown only for true.
  [[ "${DEV_MODE:-false}" == true ]] && dev_flag=" --dev"
  lxc info "$LXD_CONTAINER_NAME" >/dev/null 2>&1 ||
    die "コンテナ $LXD_CONTAINER_NAME がありません。先に ./async-setup.sh${dev_flag} で入れてください"
  run_timed_step "Resolving setup secrets" resolve_setup_secrets || exit 1
  new="$(mktemp)"
  old="$(mktemp)"
  write_settings_env "$new"
  # Both files hold the settings' secrets: they go before any way out.
  if ! lxc exec "$LXD_CONTAINER_NAME" -- cat /root/rag-dev.env >"$old" 2>/dev/null; then
    rm -f "$new" "$old"
    die "コンテナに前の設定 (/root/rag-dev.env) がありません。./async-setup.sh${dev_flag} で入れてください"
  fi
  changed="$(diff <(install_setting_lines "$old") <(install_setting_lines "$new") | sed -n 's/^> \([A-Z0-9_]*\)=.*/\1/p' | tr '\n' ' ')"
  # run_code turned on installs Docker, gVisor, the image and the broker, which
  # only the install does; turned off is applied here (99-main.sh stops the broker).
  if [[ "$(setting_value_in "$old" AI_CHAT_CODE_SANDBOX)" != true && "$(setting_value_in "$new" AI_CHAT_CODE_SANDBOX)" == true ]]; then
    changed+="AI_CHAT_CODE_SANDBOX "
  fi
  rm -f "$new" "$old"
  [[ -z "$changed" ]] ||
    die "入れるものが変わっています (${changed% })。apply-config は設定を当て直すだけなので、./async-setup.sh${dev_flag} で入れ直してください"
  run_timed_step "Pushing the settings and the installer" push_payload_support_files
  run_timed_step "Applying the configuration in the container" \
    lxc exec -t "$LXD_CONTAINER_NAME" -- bash /root/rag-container-install.sh --phase config
  run_timed_step "Configuring LXD proxy devices" configure_lxd_proxies
  log "Applied $CONFIG_FILE to $LXD_CONTAINER_NAME"
}
