# shellcheck shell=bash
# The configuration: the TOML file, its defaults and checks, and the dev
# config.

validate_port() {
  local name="$1" value="$2"
  [[ "$value" =~ ^[0-9]+$ ]] || die "$name must be a numeric TCP port: $value"
  (( value >= 1 && value <= 65535 )) || die "$name must be between 1 and 65535: $value"
}

validate_public_url() {
  local name="$1" value="$2"
  [[ "$value" == http://* || "$value" == https://* ]] || die "$name must start with http:// or https://: $value"
}

# The address of a server the app asks with a token of its own (the chat
# server's, ai-chat-settings-s1-2026-11-12.md): empty, or an http(s) URL with a
# host and no key in it, not in the clear to another machine unless
# <name>_ALLOW_PLAINTEXT says so. The backend's settings check the same
# (common::settings: service_url, Settings::validate), and this is the stricter
# of the two: only printable ASCII, so no host spelt in another script (IDN), and
# a host of letters, digits, `.`, `-`, `_`, `~` and `%` or a bracketed IPv6
# address (`127.1` and a decimal IP pass the pattern and are not taken for the
# loopback). Here the setup stops before it writes anything. The messages name
# the setting, never its value: a refused address may hold the key.
validate_service_url() {  # <name> <url> <token's name> <token> <allow plaintext>
  local name="$1" url="$2" token_name="$3" token="$4" allow="$5" rest authority host port decoded LC_ALL=C
  [[ -n "$url" ]] || return 0
  # A space, a line break, any other control character or `\`: the backend's URL
  # parser would drop or reread them, and go elsewhere than the text says.
  [[ "$url" =~ ^[!-~]*$ && "$url" != *\\* ]] ||
    die "$name に空白・改行・制御文字・\\ ・ASCII でない文字があります"
  case "${url,,}" in
    http://*|https://*) ;;
    *) die "$name は http:// か https:// の URL にしてください" ;;
  esac
  rest="${url#*://}"
  authority="${rest%%[/?#]*}"
  [[ "$authority" != *@* ]] || die "$name に利用者名やパスワード (…@) を書かないでください。鍵は $token_name に書きます"
  [[ "$rest" != *\?* ]] || die "$name に問い合わせ (?…) を書かないでください。鍵は $token_name に書きます"
  [[ "$rest" != *\#* ]] || die "$name に #… を書かないでください"
  # The token as written, or with its %XX read, letters of either case alike.
  decoded="$(printf '%b' "${url//%/\\x}" 2>/dev/null)"
  [[ -z "$token" || ( "${url,,}" != *"${token,,}"* && "${decoded,,}" != *"${token,,}"* ) ]] ||
    die "$name に $token_name が入っています。URL は秘密として扱わない (設定の画面などに出る) ので、トークンは $token_name だけに書いてください"
  [[ "$authority" =~ ^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._~%-]+)(:([0-9]{1,5}))?$ ]] ||
    die "$name のホストかポートの形が正しくありません"
  host="${BASH_REMATCH[1]}"
  port="${BASH_REMATCH[3]}"
  [[ -z "$port" ]] || (( 10#$port <= 65535 )) || die "$name のポートは 65535 までです"
  # The spellings of true the backend reads (common::env::parse_bool).
  if [[ "${url,,}" == http://* && ! "${host,,}" =~ ^(localhost|127(\.[0-9]{1,3}){3}|\[::1\])$ && ! "${allow,,}" =~ ^(1|true|yes|on)$ ]]; then
    die "$name は、ほかの機械の平文の http:// です (トークンと、利用者が送る内容が暗号化されずに流れます)。https:// にするか、TLS の無い閉じた LAN を信頼するときだけ ${name%_URL}_ALLOW_PLAINTEXT = true を書いてください"
  fi
}

# The chat server's app token: printable ASCII with no space, at most
# AI_CHAT_TOKEN_MAX_CHARS, starting AI_CHAT_TOKEN_PREFIX and no shorter than
# AI_CHAT_TOKEN_MIN_CHARS (setup/constants.json), and not one of AI-Router's
# tokens, which would be sent to the chat server. The backend's settings check
# the same (common::settings: chat_token, Settings::validate). The messages
# never repeat it.
validate_chat_token() {  # <name> <token>
  local name="$1" token="$2" LC_ALL=C
  [[ -n "$token" ]] || return 0
  [[ "$token" =~ ^[!-~]*$ ]] || die "$name に空白や印字できない文字があります (トークンは空白の無い印字できる ASCII です)"
  (( ${#token} <= AI_CHAT_TOKEN_MAX_CHARS )) || die "$name が長すぎます (${AI_CHAT_TOKEN_MAX_CHARS} 文字まで)"
  if [[ "$token" != "$AI_CHAT_TOKEN_PREFIX"* ]] || (( ${#token} < AI_CHAT_TOKEN_MIN_CHARS )); then
    die "$name は、チャットサーバーのアプリのトークン (${AI_CHAT_TOKEN_PREFIX} で始まる ${AI_CHAT_TOKEN_MIN_CHARS} 文字以上) ではありません。air_ は AI-Router のトークン、aics_ は期限つきの短いトークンです。途中で切れていないかも確かめてください"
  fi
  [[ "$token" != "${AI_ROUTER_TOKEN:-}" && "$token" != "${AI_ROUTER_WORKER_TOKEN:-}" ]] ||
    die "$name が AI-Router のトークン (AI_ROUTER_TOKEN か AI_ROUTER_WORKER_TOKEN) と同じです。チャットサーバーで作ったトークン (${AI_CHAT_TOKEN_PREFIX}…) を書いてください"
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
      if [[ ! "${PUBLIC_BIND_ADDRESS,,}" =~ ^(localhost|127(\.[0-9]{1,3}){3}|::1|\[::1\])$ ]]; then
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
  # 未設定なら空で伝搬し、コンテナ側で APP_PUBLIC_URL から導出される
  : "${FS_COOKIE_SECURE:=}"

  # --- 検証 ---
  validate_public_url APP_PUBLIC_URL "$APP_PUBLIC_URL"
  validate_public_url AUTHENTIK_PUBLIC_URL "$AUTHENTIK_PUBLIC_URL"
  validate_port APP_SERVICE_PORT "$APP_SERVICE_PORT"
  validate_port AUTHENTIK_SERVICE_PORT "$AUTHENTIK_SERVICE_PORT"
  [[ "$APP_SERVICE_PORT" != "$AUTHENTIK_SERVICE_PORT" ]] || die "APP_SERVICE_PORT and AUTHENTIK_SERVICE_PORT must be different"
  local proxy_port
  for proxy_port in "$CADDY_PROXY_PORT_APP" "$CADDY_PROXY_PORT_AUTH"; do
    [[ "$APP_SERVICE_PORT" != "$proxy_port" && "$AUTHENTIK_SERVICE_PORT" != "$proxy_port" ]] ||
      die "ポート $proxy_port は、LXD の proxy が Caddy へ PROXY ヘッダを送る口 (CADDY_PROXY_PORT_*) に使っています。APP_SERVICE_PORT・AUTHENTIK_SERVICE_PORT を変えてください"
  done
  if [[ -n "$RAG_DATA_DIR" && "$RAG_DATA_DIR" != /* ]]; then
    die "RAG_DATA_DIR must be an absolute host path when set: $RAG_DATA_DIR"
  fi
  [[ "$RAG_CONTAINER_DATA_DIR" == /* ]] || die "RAG_CONTAINER_DATA_DIR must be an absolute container path: $RAG_CONTAINER_DATA_DIR"
  [[ "$RAG_CONTAINER_DATA_DIR" != *\"* && "$RAG_CONTAINER_DATA_DIR" != *\\* ]] || die "RAG_CONTAINER_DATA_DIR must not contain quotes or backslashes: $RAG_CONTAINER_DATA_DIR"
  [[ "$AUTHENTIK_WAIT_TIMEOUT_SECONDS" =~ ^[0-9]+$ ]] || die "AUTHENTIK_WAIT_TIMEOUT_SECONDS must be numeric seconds: $AUTHENTIK_WAIT_TIMEOUT_SECONDS"
  [[ "$SSSD_WAIT_TIMEOUT_SECONDS" =~ ^[0-9]+$ ]] || die "SSSD_WAIT_TIMEOUT_SECONDS must be numeric seconds: $SSSD_WAIT_TIMEOUT_SECONDS"
  [[ "$AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS" =~ ^[0-9]+$ ]] || die "AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS must be numeric seconds: $AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS"
  (( AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS >= 1 )) || die "AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS must be at least 1 second"
  # チャットサーバー (ai-chat) のつなぐ先とトークン。値は出さずに止める (ai-chat-settings-s1-2026-11-12.md)。
  validate_chat_token AI_CHAT_TOKEN "${AI_CHAT_TOKEN:-}"
  validate_service_url AI_CHAT_URL "${AI_CHAT_URL:-}" AI_CHAT_TOKEN "${AI_CHAT_TOKEN:-}" "${AI_CHAT_ALLOW_PLAINTEXT:-false}"
}
