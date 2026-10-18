# shellcheck shell=bash
# The configuration: the TOML file, its defaults and checks, the dev config,
# and the endpoint table of what is installed.

# INSTALL_AI_* フラグから有効/無効な AI サービスユニット名を空白区切りで返す
ai_units_enabled() {
  local unit units="" install
  while read -r unit install; do
    if ai_service_installed "$install"; then units+=" $unit"; fi
  done < <(ai_services | awk '$2 != "llm" && $3 != "-" {print $3, $4}')
  printf '%s' "${units# }"
}

ai_units_disabled() {
  local unit units="" install
  while read -r unit install; do
    if ! ai_service_installed "$install"; then units+=" $unit"; fi
  done < <(ai_services | awk '$2 != "llm" && $3 != "-" {print $3, $4}')
  printf '%s' "${units# }"
}

# 入れた AI サービスだけの既定のエンドポイント表 (JSON)。AI_ENDPOINTS を書かなかった
# ときにこれを使う。入れていないサービスの行が残っていると、その仕事が存在しない
# サービスへ向かい続けた (architecture-review-install-switches-2026-10-17.md)。行の形と既定の
# モデルはバックエンドの default_ai_endpoints (common/config.rs) と同じで、全部を
# 入れたときに一致することを common/setup_script.rs の試験が見る。
installed_ai_endpoints_json() {
  local ollama_hostport rows=() name family unit install port model
  ollama_hostport="${OLLAMA_HOST:-127.0.0.1:11434}"
  ollama_hostport="${ollama_hostport#http://}"
  ollama_hostport="${ollama_hostport#https://}"
  [[ "$ollama_hostport" == 0.0.0.0:* ]] && ollama_hostport="127.0.0.1:${ollama_hostport#0.0.0.0:}"
  while read -r name family unit install port model; do
    ai_service_installed "$install" || continue
    if [[ "$family" == "llm" ]]; then
      rows+=("{\"service\":\"${name}\",\"url\":\"http://${ollama_hostport}\",\"group\":\"gpu1\",\"model\":\"${model}\",\"caption\":true,\"chat_default\":true}")
    else
      rows+=("{\"service\":\"${name}\",\"url\":\"http://127.0.0.1:${port}\",\"group\":\"gpu1\"}")
    fi
  done < <(ai_services)
  local IFS=,
  printf '[%s]' "${rows[*]}"
}

validate_port() {
  local name="$1" value="$2"
  [[ "$value" =~ ^[0-9]+$ ]] || die "$name must be a numeric TCP port: $value"
  (( value >= 1 && value <= 65535 )) || die "$name must be between 1 and 65535: $value"
}

validate_public_url() {
  local name="$1" value="$2"
  [[ "$value" == http://* || "$value" == https://* ]] || die "$name must start with http:// or https://: $value"
}

# dev の TOML 設定を作る: 本番の rag-deploy.toml (無ければテンプレート) を写し、
# dev 用の値を set_toml_keys.py で書く。待ち受けのアドレスは本番の設定か
# DEV_PUBLIC_BIND_ADDRESS から取り、どちらにも無ければ止める (既定のアドレスは無い。architecture-review-setup-basics-2026-10-18.md)。
create_dev_toml_config() {
  local base_config base_bind dev_container dev_bind dev_app_port dev_auth_port
  local -a keys=()
  base_config="${BASE_CONFIG_FILE:-rag-deploy.toml}"
  [[ -f "$base_config" ]] || base_config="$SCRIPT_DIR/rag-deploy.toml.example"
  [[ -f "$base_config" ]] || die "Config file not found: $CONFIG_FILE (テンプレート rag-deploy.toml.example もありません)"
  command -v python3 >/dev/null 2>&1 || die "TOML 設定には python3 が必要です"
  cp "$base_config" "$CONFIG_FILE"
  chmod 600 "$CONFIG_FILE" 2>/dev/null || true
  base_bind="$(python3 -c 'import sys, tomllib
def flat(m):
    for k, v in m.items():
        yield from (flat(v) if isinstance(v, dict) else [(k, v)])
print(dict(flat(tomllib.load(open(sys.argv[1], "rb")))).get("PUBLIC_BIND_ADDRESS", ""))' "$CONFIG_FILE")" ||
    die "$base_config を TOML として読めません"
  dev_container="${DEV_LXD_CONTAINER_NAME:-rag-system-dev}"
  dev_bind="${DEV_PUBLIC_BIND_ADDRESS:-$base_bind}"
  if [[ -z "$dev_bind" ]]; then
    rm -f "$CONFIG_FILE"
    die "dev の待ち受けのアドレスがありません。rag-deploy.toml に PUBLIC_BIND_ADDRESS を書くか、DEV_PUBLIC_BIND_ADDRESS を渡してください"
  fi
  dev_app_port="${DEV_APP_SERVICE_PORT:-28080}"
  dev_auth_port="${DEV_AUTHENTIK_SERVICE_PORT:-29000}"
  keys=(
    "LXD_CONTAINER_NAME=$dev_container"
    "PUBLIC_BIND_ADDRESS=$dev_bind"
    "CONTAINER_TIMEZONE=Asia/Tokyo"
    "APP_SERVICE_PORT=$dev_app_port"
    "AUTHENTIK_SERVICE_PORT=$dev_auth_port"
    "APP_PUBLIC_URL=${DEV_APP_PUBLIC_URL:-http://${dev_bind}:${dev_app_port}}"
    "AUTHENTIK_PUBLIC_URL=${DEV_AUTHENTIK_PUBLIC_URL:-http://${dev_bind}:${dev_auth_port}}"
    "RECREATE_CONTAINER=${DEV_RECREATE_CONTAINER:-false}"
    "FS_INSTANCE_NAME=${DEV_FS_INSTANCE_NAME:-RAG System Dev}"
  )
  [[ -n "${DEV_RAG_DATA_DIR:-}" ]] && keys+=("RAG_DATA_DIR=$DEV_RAG_DATA_DIR")
  python3 "$SCRIPT_DIR/scripts/setup/set_toml_keys.py" "$CONFIG_FILE" "${keys[@]}" ||
    die "$CONFIG_FILE に dev 用の値を書けませんでした"
  log "Created dev config $CONFIG_FILE from $base_config"
}

ensure_config() {
  [[ -f "$CONFIG_FILE" ]] && return 0
  if [[ "$DEV_MODE" == "true" ]]; then
    create_dev_toml_config
    return 0
  fi
  [[ -f "$SCRIPT_DIR/rag-deploy.toml.example" ]] || die "Config file not found: $CONFIG_FILE"
  cp "$SCRIPT_DIR/rag-deploy.toml.example" "$CONFIG_FILE"
  chmod 600 "$CONFIG_FILE" 2>/dev/null || true
  log "Created $CONFIG_FILE from rag-deploy.toml.example"
  log "Edit $CONFIG_FILE (PUBLIC_BIND_ADDRESS は必須), then re-run ./async-setup.sh"
  exit 0
}

require_tools() {
  command -v lxc >/dev/null 2>&1 || die "lxc command not found. Install/initialize LXD first."
  command -v tar >/dev/null 2>&1 || die "tar command not found."
  command -v curl >/dev/null 2>&1 || die "curl command not found."
}

# CONFIG_FILE (TOML) を tomllib で読む。TOML のセクションは整理用で、キー名が
# そのまま設定名 (settings_table 参照)。[env] セクションだけは特別で、表に無い
# 環境変数を自由に伝搬させる逃げ道。
load_config_file() {
  command -v python3 >/dev/null 2>&1 || die "TOML 設定には python3 が必要です"
  local parsed table_file sidecar
  table_file="$(mktemp)"
  settings_table >"$table_file"
  parsed="$(python3 "$SCRIPT_DIR/scripts/setup/load_toml_config.py" "$CONFIG_FILE" "$table_file")" \
    || { rm -f "$table_file"; die "TOML 設定の読み込みに失敗しました: $CONFIG_FILE"; }
  rm -f "$table_file"
  eval "$parsed"
  # 自動生成された秘密は TOML 本体ではなくサイドカー (.secrets.env) に永続化される
  sidecar="$(host_secrets_file)"
  if [[ -f "$sidecar" ]]; then
    # shellcheck disable=SC1090
    source "$sidecar"
  fi
  : "${RAG_EXTRA_ENV_VARS:=}"
}

source_config() {
  load_config_file

  # backend.env に書く設定のうち、運用者が値を書かなかったもの。以降の既定値の
  # 適用で埋まるが、バックエンドはこれを「既定値」として扱い、管理画面で
  # 保存した値の上には重ねない (PA-16。書くと再起動のたびに既定値へ戻った)。
  # 秘密は既定値ではないので数えない (作った値も読み戻した値も、そのまま使う)。
  RAG_DEFAULTED_SETTINGS=""
  local defaulted_name secret_names
  secret_names=" $(settings_secret_names | tr '\n' ' ') "
  for defaulted_name in $(settings_for_dest b); do
    [[ "$secret_names" == *" $defaulted_name "* ]] && continue
    # 認証のスイッチは、書かなくても既定値ではなく運用者の値として扱う。設定画面で
    # 切った値が、セットアップの確認 (SC-77) を通らずに残るのを防ぐ (SD-49)。
    [[ "$defaulted_name" == FS_AUTH_ENABLED ]] && continue
    if [[ -z "${!defaulted_name:-}" ]]; then
      RAG_DEFAULTED_SETTINGS+="${RAG_DEFAULTED_SETTINGS:+ }$defaulted_name"
    fi
  done

  # --- 設定レジストリ表で !code の特殊デフォルト ---
  if [[ "$DEV_MODE" == "true" ]]; then
    : "${LXD_CONTAINER_NAME:=rag-system-dev}"
    : "${FS_INSTANCE_NAME:=RAG System Dev}"
  else
    : "${LXD_CONTAINER_NAME:=rag-system}"
    : "${FS_INSTANCE_NAME:=RAG System}"
  fi

  # AI 専用ノードの FS_AI_INTERNAL_API_TOKEN は作ってはいけない: メインノードと
  # 同じ値でなければゲートウェイもサービスも全リクエストを拒否する。コンテナが
  # もうあれば、前回の写しから読み戻せるので resolve_setup_secrets で見る。
  # 無いのに値も無ければ、コンテナを作る前にここで止める。
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" && -z "${FS_AI_INTERNAL_API_TOKEN:-}" ]] &&
    ! lxc info "$LXD_CONTAINER_NAME" >/dev/null 2>&1; then
    die "RAG_NODE_ROLE=ai では FS_AI_INTERNAL_API_TOKEN が必須です。メインノードの <設定名>.secrets.env の値をこのノードの設定へコピーしてください"
  fi

  # 待ち受けのアドレスに既定値は無い。特定のホストのアドレスを既定にしていたので、
  # 書かずに流すと存在しないアドレスで proxy を立てようとし、公開の URL もそれを
  # 基にした (architecture-review-setup-basics-2026-10-18.md)。公開の URL の既定はこのアドレスから作る。
  [[ -n "${PUBLIC_BIND_ADDRESS:-}" ]] ||
    die "PUBLIC_BIND_ADDRESS がありません。$CONFIG_FILE の [deploy] に、LXD の proxy がホストで待ち受けるアドレス (例: 127.0.0.1、LAN や Tailscale のアドレス) を書いてください"

  # 表のデフォルトを一括適用 (デフォルト値の定義は settings_table に一元化)
  apply_setting_defaults

  # Authentik の LDAP は利用者の主グループの GID を UID と同じ番号にする。グループの
  # GID の範囲が利用者の UID の範囲と重なると、主グループの番号が管理者グループの
  # 番号と同じ利用者が、OS の上でその一員になる (SC-32)。グループは利用者の上に置く。
  if ! [[ "$AUTHENTIK_LDAP_UID_START" =~ ^[0-9]+$ && "$AUTHENTIK_LDAP_GID_START" =~ ^[0-9]+$ ]]; then
    die "AUTHENTIK_LDAP_UID_START / AUTHENTIK_LDAP_GID_START は数で指定してください"
  fi
  # 利用者の UID の範囲は、開始値から 100 万まで。変換器の uid (3000000 から) は
  # その上に置く。範囲に入ると、ACL の `*` が変換器に効いてしまう (SD-15)。
  if (( AUTHENTIK_LDAP_UID_START > 2000000 )); then
    die "AUTHENTIK_LDAP_UID_START=${AUTHENTIK_LDAP_UID_START} は大きすぎます。2000000 以下にしてください (変換器の uid が 3000000 から始まり、その上に置く必要があります)"
  fi
  if (( AUTHENTIK_LDAP_GID_START < AUTHENTIK_LDAP_UID_START + 1000000 )); then
    die "AUTHENTIK_LDAP_GID_START=${AUTHENTIK_LDAP_GID_START} は利用者の UID の範囲と重なります。AUTHENTIK_LDAP_UID_START (${AUTHENTIK_LDAP_UID_START}) より 100 万以上大きくしてください"
  fi

  # 認証のスイッチは書き間違いで開く側に倒れる (バックエンドは読めない値で起動を
  # 止めるが、ここで先に止める。PA-15)。
  case "${FS_AUTH_ENABLED,,}" in
    true|false|1|0|yes|no|on|off) ;;
    *) die "FS_AUTH_ENABLED=${FS_AUTH_ENABLED@Q} は真偽値ではありません (true か false)" ;;
  esac
  # 無認証の構成では、届く全員が管理者として全 API に入れる。ループバック以外の
  # アドレスに出すのは、明示の確認があるときだけ (SC-77)。外からの要求は Caddy が
  # ループバックから中継するので、FS_API_BIND_HOST では絞れない。
  case "${FS_AUTH_ENABLED,,}" in
    false|0|no|off)
      if [[ "${RAG_NODE_ROLE:-full}" != "ai" &&
            ! "${PUBLIC_BIND_ADDRESS,,}" =~ ^(localhost|127(\.[0-9]{1,3}){3}|::1|\[::1\])$ ]]; then
        [[ "${ALLOW_NO_AUTH_REMOTE,,}" == "true" ]] ||
          die "FS_AUTH_ENABLED=false のまま PUBLIC_BIND_ADDRESS=${PUBLIC_BIND_ADDRESS@Q} に出そうとしています。そのアドレスに届く全員が、管理者として全利用者のファイルと設定に入れます。PUBLIC_BIND_ADDRESS をループバック (127.0.0.1) にするか、認めるなら ALLOW_NO_AUTH_REMOTE = true を書いてください"
        log "WARNING: 認証なしで $PUBLIC_BIND_ADDRESS に出します (ALLOW_NO_AUTH_REMOTE=true)。届く全員が管理者です"
      fi
      ;;
  esac
  # 無認証に「なれる」構成か: 待ち受けがループバックか、ALLOW_NO_AUTH_REMOTE の確認が
  # あるとき。設定画面の認証のスイッチ (SD-49) と、コンテナの Caddy の口を LXD の
  # ブリッジから閉じる規則 (SD-40) が、これを見る。
  if [[ "${PUBLIC_BIND_ADDRESS,,}" =~ ^(localhost|127(\.[0-9]{1,3}){3}|::1|\[::1\])$ ||
        "${ALLOW_NO_AUTH_REMOTE,,}" == "true" ]]; then
    RAG_NO_AUTH_ALLOWED=true
  else
    RAG_NO_AUTH_ALLOWED=false
  fi

  # SSSD_LDAP_URI には SSSD の bind パスワードと、WebDAV の Basic 認証で backend が
  # bind する利用者のパスワードが送られる。平文の ldap:// はループバックだけにし、
  # それ以外は ldaps:// にする (証明書はどちらのクライアントも検証する。PA-303)。
  ldap_loopback_re='^ldap://(localhost|127(\.[0-9]{1,3}){3}|\[::1\])(:[0-9]+)?/?$'
  if [[ "${SSSD_LDAP_URI,,}" != ldaps://* && ! "${SSSD_LDAP_URI,,}" =~ $ldap_loopback_re ]]; then
    die "SSSD_LDAP_URI=${SSSD_LDAP_URI@Q}: ループバック以外の LDAP には ldaps:// を使ってください (ldap:// ではパスワードが平文で流れます)"
  fi

  # --- 表では表現できない導出値 ---
  RAG_DATA_DIR_HOST_MOUNT=false
  if [[ -n "$RAG_DATA_DIR" ]]; then
    RAG_DATA_DIR_HOST_MOUNT=true
  fi
  # --- ノード役割 ---
  # ai: 選んだ AI サービス (INSTALL_OLLAMA / INSTALL_AI_*) と AI ゲートウェイだけを
  #     置く分離ノード。バックエンド/フロント/認証基盤/Docker/SMB は持たない。
  case "${RAG_NODE_ROLE:-full}" in
    full) ;;
    ai)
      [[ "$DEV_MODE" == "true" ]] && die "RAG_NODE_ROLE=ai は --dev モードでは使えません"
      INSTALL_BACKEND=false
      INSTALL_FRONTEND=false
      FS_SMB_ENABLED=false
      AI_GATEWAY_ENABLED=true
      ;;
    *) die "RAG_NODE_ROLE は full か ai を指定してください (現在: $RAG_NODE_ROLE)" ;;
  esac
  if [[ "$AI_GATEWAY_ENABLED" == "true" ]]; then
    if ! [[ "$AI_GATEWAY_PORT" =~ ^[0-9]+$ ]] || (( AI_GATEWAY_PORT < 1 || AI_GATEWAY_PORT > 65535 )); then
      die "AI_GATEWAY_PORT が不正です: $AI_GATEWAY_PORT"
    fi
    if [[ "$RAG_NODE_ROLE" != "ai" && ( "$AI_GATEWAY_PORT" == "$APP_SERVICE_PORT" || "$AI_GATEWAY_PORT" == "$AUTHENTIK_SERVICE_PORT" ) ]]; then
      die "AI_GATEWAY_PORT ($AI_GATEWAY_PORT) がアプリ/Authentik のポートと重複しています"
    fi
  fi
  # whisper サービスはバックエンドと同じ cargo ワークスペースのバイナリを使う
  # (AI ノードでは build_backend が whisper_service と rag_convert_run だけを単体ビルドする)
  if [[ "$INSTALL_AI_WHISPER" == "true" && "$INSTALL_BACKEND" != "true" && "$RAG_NODE_ROLE" != "ai" ]]; then
    log "WARNING: INSTALL_AI_WHISPER=true はバックエンドのビルド成果物が必要なため無効化します (INSTALL_BACKEND=false)"
    INSTALL_AI_WHISPER=false
  fi
  # 入れたサービスだけの表 (AR-40)。運用者が書いた表があればそちら。
  [[ -n "${AI_ENDPOINTS:-}" ]] || AI_ENDPOINTS="$(installed_ai_endpoints_json)"
  if [[ -z "${FS_BACKENDS:-}" ]]; then
    FS_BACKENDS="[{\"name\":\"\",\"backend_type\":\"object\",\"storage_pools\":[{\"path\":\"$RAG_CONTAINER_DATA_DIR/files\",\"group\":\"default\"}]}]"
  fi
  if command -v python3 >/dev/null 2>&1; then
    local normalized_backends
    normalized_backends="$(
      python3 "$SCRIPT_DIR/scripts/setup/normalize_fs_backends.py" "$FS_BACKENDS"
    )" || die "FS_BACKENDS must be valid JSON"
    FS_BACKENDS="$normalized_backends"
  fi
  if [[ -f "$RAG_NATIVE_SOURCE_ROOT/llama.cpp/models/bge-m3-q8_0.gguf" ]]; then
    : "${AI_EMBEDDING_NATIVE_MODEL:=$RAG_NATIVE_SOURCE_ROOT/llama.cpp/models/bge-m3-q8_0.gguf}"
  else
    : "${AI_EMBEDDING_NATIVE_MODEL:=ggml-org/bge-m3-Q8_0-GGUF:Q8_0}"
  fi
  # 未設定なら空で伝搬し、コンテナ側で APP_PUBLIC_URL から導出される
  : "${FS_COOKIE_SECURE:=}"

  # --- 検証 ---
  validate_public_url APP_PUBLIC_URL "$APP_PUBLIC_URL"
  validate_public_url AUTHENTIK_PUBLIC_URL "$AUTHENTIK_PUBLIC_URL"
  validate_port APP_SERVICE_PORT "$APP_SERVICE_PORT"
  validate_port AUTHENTIK_SERVICE_PORT "$AUTHENTIK_SERVICE_PORT"
  [[ "$APP_SERVICE_PORT" != "$AUTHENTIK_SERVICE_PORT" ]] || die "APP_SERVICE_PORT and AUTHENTIK_SERVICE_PORT must be different"
  local proxy_port
  for proxy_port in "$CADDY_PROXY_PORT_APP" "$CADDY_PROXY_PORT_AUTH" "$CADDY_PROXY_PORT_AI"; do
    [[ "$APP_SERVICE_PORT" != "$proxy_port" && "$AUTHENTIK_SERVICE_PORT" != "$proxy_port" && "${AI_GATEWAY_PORT:-}" != "$proxy_port" ]] ||
      die "ポート $proxy_port は、LXD の proxy が Caddy へ PROXY ヘッダを送る口 (CADDY_PROXY_PORT_*) に使っています。APP_SERVICE_PORT・AUTHENTIK_SERVICE_PORT・AI_GATEWAY_PORT を変えてください"
  done
  if [[ -n "$RAG_DATA_DIR" && "$RAG_DATA_DIR" != /* ]]; then
    die "RAG_DATA_DIR must be an absolute host path when set: $RAG_DATA_DIR"
  fi
  [[ "$RAG_CONTAINER_DATA_DIR" == /* ]] || die "RAG_CONTAINER_DATA_DIR must be an absolute container path: $RAG_CONTAINER_DATA_DIR"
  [[ "$RAG_CONTAINER_DATA_DIR" != *\"* && "$RAG_CONTAINER_DATA_DIR" != *\\* ]] || die "RAG_CONTAINER_DATA_DIR must not contain quotes or backslashes: $RAG_CONTAINER_DATA_DIR"
  [[ "$AUTHENTIK_WAIT_TIMEOUT_SECONDS" =~ ^[0-9]+$ ]] || die "AUTHENTIK_WAIT_TIMEOUT_SECONDS must be numeric seconds: $AUTHENTIK_WAIT_TIMEOUT_SECONDS"
  [[ "$SSSD_WAIT_TIMEOUT_SECONDS" =~ ^[0-9]+$ ]] || die "SSSD_WAIT_TIMEOUT_SECONDS must be numeric seconds: $SSSD_WAIT_TIMEOUT_SECONDS"
  [[ "$SEARXNG_PORT" =~ ^[0-9]+$ ]] || die "SEARXNG_PORT must be numeric TCP port: $SEARXNG_PORT"
  (( SEARXNG_PORT >= 1 && SEARXNG_PORT <= 65535 )) || die "SEARXNG_PORT must be between 1 and 65535: $SEARXNG_PORT"
  [[ "$AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS" =~ ^[0-9]+$ ]] || die "AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS must be numeric seconds: $AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS"
  (( AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS >= 1 )) || die "AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS must be at least 1 second"
}
