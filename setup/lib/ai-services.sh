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
# 動かすプログラム (runtime) で待ち受けが決まる: Ollama は OLLAMA_HOST、ai-worker の
# モードは AI_WORKER_HOST、Whisper はループバック。
ai_gateway_services() {
  local worker_host="${AI_WORKER_HOST:-127.0.0.1}" ollama_hostport name install port runtime
  [[ "$worker_host" == "0.0.0.0" || -z "$worker_host" ]] && worker_host="127.0.0.1"
  ollama_hostport="${OLLAMA_HOST:-127.0.0.1:11434}"
  ollama_hostport="${ollama_hostport#http://}"
  ollama_hostport="${ollama_hostport#https://}"
  [[ "$ollama_hostport" == 0.0.0.0:* ]] && ollama_hostport="127.0.0.1:${ollama_hostport#0.0.0.0:}"
  while read -r name _ _ install port _ runtime; do
    ai_service_installed "$install" || continue
    case "$runtime" in
      ollama) printf '%s %s\n' "$name" "$ollama_hostport" ;;
      ai-worker) printf '%s %s:%s\n' "$name" "$worker_host" "$port" ;;
      whisper) printf '%s 127.0.0.1:%s\n' "$name" "$port" ;;
    esac
  done < <(ai_services)
  return 0
}
