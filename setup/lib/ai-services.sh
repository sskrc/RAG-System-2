# shellcheck shell=bash
# AI サービスの一覧は deploy/ai-services.json の 1 つ (セットアップ・バックエンド・
# AI ワーカー・画面が読む。architecture-review-ai-services-2026-10-18.md)。コンテナ側の
# インストールスクリプトにも、このファイルをそのまま入れる (setup/bundle-container.sh。
# そこでは一覧を展開した木の /opt/rag-system から読む)。
AI_SERVICES_MANIFEST="${AI_SERVICES_MANIFEST:-$SCRIPT_DIR/deploy/ai-services.json}"

# 一覧を 1 サービス 1 行で出す: 「name family unit install port model runtime」(無いものは -)。
# family はバックエンドが話す約束、runtime はこのリポジトリが動かすプログラム
# (ollama・ai-worker・whisper)。runtime の無いサービスは別の機械のエンジンで、
# セットアップは何も入れない (unit・install・port も無い。chat-features-2026-10-22.md S)。
ai_services() {
  python3 - "$AI_SERVICES_MANIFEST" <<'PY'
import json, sys
for s in json.load(open(sys.argv[1]))["services"]:
    print(s["name"], s["family"], *(str(s.get(key) or "-") for key in ("unit", "install", "port", "model", "runtime")))
PY
}

# 一覧の install の設定 (INSTALL_AI_* など。引数はその名前) で入れるサービスか。
# 無ければ入れない。
ai_service_installed() {
  [[ "$1" != "-" && "${!1:-true}" == "true" ]]
}

# 入れるサービスの name を空白区切りで出す。バックエンドの既定のエンドポイント表は、
# この一覧のサービスの行だけになる (AI_INSTALLED_SERVICES。表を作るのはバックエンドの
# default_ai_endpoints の 1 か所で、ここは何を入れたかを渡すだけ)。入れていないサービスの
# 行が残っていると、その仕事が存在しないサービスへ向かい続けた
# (architecture-review-install-switches-2026-10-17.md)。
installed_ai_services() {
  local name family unit install names=()
  while read -r name family unit install _; do
    ai_service_installed "$install" && names+=("$name")
  done < <(ai_services)
  printf '%s' "${names[*]}"
}

# サービス (引数は name) のポート (一覧の port)。
ai_service_port() {
  local name family unit install port
  while read -r name family unit install port _; do
    [[ "$name" == "$1" ]] && printf '%s' "$port"
  done < <(ai_services)
  return 0
}

# このノードに入れる、このリポジトリが動かす AI サービス (ai-worker のモードと Whisper。
# Ollama は別) のポートを 1 行に 1 つ出す。どれも鍵を確かめないので、つないでよい
# 利用者はループバックの番が決める (write_loopback_guard)。
ai_local_service_ports() {
  local install port runtime
  while read -r _ _ _ install port _ runtime; do
    ai_service_installed "$install" || continue
    if [[ "$runtime" == "ai-worker" || "$runtime" == "whisper" ]]; then
      printf '%s\n' "$port"
    fi
  done < <(ai_services)
  return 0
}

# セットアップが入れうる AI サービスのユニット (Ollama は除く: ai-worker のモードと
# Whisper のサービス)。1 行に 1 つ。
ai_service_units() {
  local unit runtime
  while read -r _ _ unit _ _ _ runtime; do
    if [[ "$runtime" == "ai-worker" || "$runtime" == "whisper" ]]; then
      printf '%s\n' "$unit"
    fi
  done < <(ai_services)
  return 0
}

# The app's own units on this node (the AI services' are ai_service_units):
# the converter broker's socket (the Whisper service's ffmpeg runs through it
# on an AI node too), on a main node with the backend the embedding server,
# the backend and the index worker, and the Vite server of a dev setup. The
# installer starts them (start_app_units); a dev setup's host stops them
# before it mounts the tree again (stop_dev_units).
app_units() {
  printf '%s\n' rag-convert.socket
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" && "${INSTALL_BACKEND:-true}" == "true" ]]; then
    printf '%s\n' rag-llama-embedding rag-backend rag-index-worker
  fi
  if [[ "${DEV_MODE:-false}" == "true" && "${INSTALL_FRONTEND:-true}" == "true" ]]; then
    printf '%s\n' rag-frontend-dev
  fi
}

# AI ゲートウェイが公開するサービスを「service upstream(host:port)」で1行ずつ出す。
# 入れたものだけ。パスは /<service>/ で、そのまま ai_endpoints の service 名と一致する。
# Ollama は OLLAMA_HOST で待ち受ける。ai-worker のモードと Whisper はループバックだけで
# 待ち受け、鍵を確かめない (確かめるのはゲートウェイ、ai-backend-api-keys-2026-10-28.md)。
ai_gateway_services() {
  local ollama_hostport name install port runtime
  ollama_hostport="${OLLAMA_HOST:-127.0.0.1:11434}"
  ollama_hostport="${ollama_hostport#http://}"
  ollama_hostport="${ollama_hostport#https://}"
  [[ "$ollama_hostport" == 0.0.0.0:* ]] && ollama_hostport="127.0.0.1:${ollama_hostport#0.0.0.0:}"
  while read -r name _ _ install port _ runtime; do
    ai_service_installed "$install" || continue
    case "$runtime" in
      ollama) printf '%s %s\n' "$name" "$ollama_hostport" ;;
      ai-worker | whisper) printf '%s 127.0.0.1:%s\n' "$name" "$port" ;;
    esac
  done < <(ai_services)
  return 0
}

# AI ゲートウェイが受ける鍵 (AI_GATEWAY_API_KEYS、カンマ区切り) を 1 行に 1 つ出す。
# 鍵の文字は RFC 6750 の b64token (A-Z a-z 0-9 - . _ ~ + / と末尾の =) だけ。
# Caddy の header の照合では * が「何でも」になり、" は Caddyfile を壊すので、
# それ以外の文字を含む鍵や、鍵が 1 つも無いときは止める。
ai_gateway_api_keys() {
  local key count=0
  local -a keys=()
  IFS=',' read -r -a keys <<<"${AI_GATEWAY_API_KEYS:-}"
  for key in "${keys[@]}"; do
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ -n "$key" ]] || continue
    [[ "$key" =~ ^[A-Za-z0-9._~+/-]+=*$ ]] ||
      die "AI_GATEWAY_API_KEYS に使えない文字を含む鍵があります (使えるのは A-Z a-z 0-9 - . _ ~ + / と末尾の =)"
    printf '%s\n' "$key"
    count=$((count + 1))
  done
  ((count > 0)) || die "AI_GATEWAY_API_KEYS が空です。AI ゲートウェイは鍵なしでは開きません"
  return 0
}
