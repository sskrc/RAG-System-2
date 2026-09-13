#!/usr/bin/env bash
set -Eeuo pipefail

# サブコマンド: `settings` は設定リファレンスの表示 (セットアップは実行しない)
SETTINGS_MODE=false
SETTINGS_ARGS=()
if [[ "${1:-}" == "settings" ]]; then
  SETTINGS_MODE=true
  shift
  SETTINGS_ARGS=("$@")
  set --
fi

DEV_MODE=false
if [[ "${1:-}" == "--dev" ]]; then
  DEV_MODE=true
  shift
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ $# -gt 0 ]]; then
  CONFIG_FILE="$1"
elif [[ "$DEV_MODE" == "true" ]]; then
  # TOML 設定が存在すればそれを優先する (.env は従来互換)
  if [[ -f "rag-dev.toml" ]]; then
    CONFIG_FILE="rag-dev.toml"
  else
    CONFIG_FILE="rag-dev.env"
  fi
else
  if [[ -f "rag-deploy.toml" ]]; then
    CONFIG_FILE="rag-deploy.toml"
  else
    CONFIG_FILE="rag-deploy.env"
  fi
fi

log() {
  printf '\n[%s] %s\n' "$(date +'%H:%M:%S')" "$*"
}

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

now_ns() {
  date +%s%N
}

format_duration_ns() {
  local ns="${1:-0}"
  local total_ms=$(( (ns + 500000) / 1000000 ))
  local hours=$(( total_ms / 3600000 ))
  local minutes=$(( (total_ms / 60000) % 60 ))
  local seconds=$(( (total_ms / 1000) % 60 ))
  local millis=$(( total_ms % 1000 ))

  if (( hours > 0 )); then
    printf '%dh %02dm %02d.%03ds' "$hours" "$minutes" "$seconds" "$millis"
  elif (( minutes > 0 )); then
    printf '%dm %02d.%03ds' "$minutes" "$seconds" "$millis"
  else
    printf '%d.%03ds' "$seconds" "$millis"
  fi
}

run_timed_step() {
  local label="$1"
  shift
  local started_ns ended_ns elapsed_ns rc

  started_ns="$(now_ns)"
  if "$@"; then
    rc=0
  else
    rc=$?
  fi
  ended_ns="$(now_ns)"
  elapsed_ns=$((ended_ns - started_ns))

  if (( rc == 0 )); then
    log "$label completed in $(format_duration_ns "$elapsed_ns")"
  else
    log "$label failed after $(format_duration_ns "$elapsed_ns") (rc=$rc)"
  fi

  return "$rc"
}

rand_b64() {
  local bytes="${1:-36}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 "$bytes" | tr -d '\n'
  else
    head -c "$bytes" /dev/urandom | base64 | tr -d '\n'
  fi
}

shell_quote() {
  printf '%q' "$1"
}

# INSTALL_AI_* フラグから有効/無効な AI サービスユニット名を空白区切りで返す
ai_units_enabled() {
  local units=""
  [[ "${INSTALL_AI_YOMITOKU:-true}" == "true" ]] && units+=" rag-yomitoku"
  [[ "${INSTALL_AI_FACE:-true}" == "true" ]] && units+=" rag-face"
  [[ "${INSTALL_AI_CLIP:-true}" == "true" ]] && units+=" rag-clip"
  [[ "${INSTALL_AI_WHISPER:-true}" == "true" ]] && units+=" rag-whisper"
  printf '%s' "${units# }"
}

ai_units_disabled() {
  local units=""
  [[ "${INSTALL_AI_YOMITOKU:-true}" == "true" ]] || units+=" rag-yomitoku"
  [[ "${INSTALL_AI_FACE:-true}" == "true" ]] || units+=" rag-face"
  [[ "${INSTALL_AI_CLIP:-true}" == "true" ]] || units+=" rag-clip"
  [[ "${INSTALL_AI_WHISPER:-true}" == "true" ]] || units+=" rag-whisper"
  printf '%s' "${units# }"
}

# AI ゲートウェイが公開するサービスを「service upstream(host:port)」で1行ずつ出す。
# INSTALL_* で選ばれたものだけ。パスは /<service>/ で、そのまま ai_endpoints の
# service 名と一致する (ollama/yomitoku/face/clip/whisper)。
# ※ コンテナ側インストールスクリプトにも同名の複製がある (両方を更新すること)。
ai_gateway_services() {
  local worker_host="${AI_WORKER_HOST:-127.0.0.1}" ollama_hostport
  [[ "$worker_host" == "0.0.0.0" || -z "$worker_host" ]] && worker_host="127.0.0.1"
  ollama_hostport="${OLLAMA_HOST:-127.0.0.1:11434}"
  ollama_hostport="${ollama_hostport#http://}"
  ollama_hostport="${ollama_hostport#https://}"
  [[ "$ollama_hostport" == 0.0.0.0:* ]] && ollama_hostport="127.0.0.1:${ollama_hostport#0.0.0.0:}"
  [[ "${INSTALL_OLLAMA:-true}" == "true" ]] && printf 'ollama %s\n' "$ollama_hostport"
  [[ "${INSTALL_AI_YOMITOKU:-true}" == "true" ]] && printf 'yomitoku %s:8601\n' "$worker_host"
  [[ "${INSTALL_AI_FACE:-true}" == "true" ]] && printf 'face %s:8602\n' "$worker_host"
  [[ "${INSTALL_AI_CLIP:-true}" == "true" ]] && printf 'clip %s:8603\n' "$worker_host"
  [[ "${INSTALL_AI_WHISPER:-true}" == "true" ]] && printf 'whisper 127.0.0.1:8604\n'
  return 0
}

# =============================================================================
# 設定レジストリ (Single Source of Truth)
#
# 全設定を1行1設定で定義する: NAME|書き込み先|デフォルト|説明
#   書き込み先: h=ホストのみ / c=コンテナへ伝搬 (/root/rag-dev.env)
#               b=backend.env にも書く / a=ai-worker.env にも書く
#               x=特殊 (専用ロジックで生成される。文書化のための行)
#   デフォルト: 文字列。$VAR 参照は解決時に展開される。特殊値:
#     !secret:N = 未設定なら rand_b64 N で自動生成し設定ファイル側へ永続化
#     !code     = source_config 内の専用ロジックで導出 (行は文書化と伝搬用)
#
# 設定一覧を見るには: ./async-setup.sh settings
# TOML リファレンスを出すには: ./async-setup.sh settings --toml
# =============================================================================
settings_table() {
  cat <<'TABLE'
DEV_MODE|c|!code|--dev フラグで設定される (直接編集しない)
CONTAINER_TIMEZONE|c||コンテナのタイムゾーン (未設定=UTC、devブートストラップはAsia/Tokyo)
LXD_CONTAINER_NAME|h|!code|LXDコンテナ名 (既定: prod=rag-system / dev=rag-system-dev)
APP_PUBLIC_URL|c|http://100.89.33.65:28080|アプリの公開URL (ブラウザがアクセスするURL)
AUTHENTIK_PUBLIC_URL|c|http://100.89.33.65:29000|Authentik (認証基盤) の公開URL
FS_INSTANCE_NAME|cb|!code|UIに表示するインスタンス名 (既定: prod=RAG System / dev=RAG System Dev)
LXD_IMAGE|h|ubuntu:26.04|LXDコンテナのベースイメージ
RECREATE_CONTAINER|h|false|true で既存コンテナを破棄して再作成
PUBLIC_BIND_ADDRESS|h|100.89.33.65|LXD proxy がホスト側で LISTEN するアドレス
APP_SERVICE_PORT|c|28080|アプリのホスト公開ポート (Caddy への proxy)
AUTHENTIK_SERVICE_PORT|c|29000|Authentik のホスト公開ポート
ENABLE_GPU|h|auto|GPUパススルー (auto/none/1/GPU UUID/JSON指定)
DEV_SOURCE_DIR|h|$SCRIPT_DIR|devモードでコンテナにマウントするリポジトリのパス
DEV_FRONTEND_PORT|c|5173|devモードの Vite dev サーバポート
RAG_DATA_DIR|h||ホスト側データディレクトリ (空=LXDストレージに保存)
RAG_CONTAINER_DATA_DIR|c|/srv/rag-data|コンテナ内のデータディレクトリ
RAG_NODE_ROLE|c|full|ノードの役割 (full=全部 / ai=選んだAIサービスとAIゲートウェイだけを置く分離ノード。バックエンド/フロント/認証基盤/Dockerは入れない)
AI_GATEWAY_ENABLED|c|false|AIゲートウェイ: Caddy が AI_GATEWAY_PORT の1ポートで /ollama /yomitoku /face /clip /whisper を X-Internal-Token 検証付きで公開する (RAG_NODE_ROLE=ai では常に true)
AI_GATEWAY_PORT|c|28090|AIゲートウェイのホスト公開ポート (メインノードには http://<このホスト>:<port>/<service> を登録する)
INSTALL_BACKEND|c|true|バックエンド (Rust) をビルド・起動するか
INSTALL_FRONTEND|c|true|フロントエンドをビルドするか
INSTALL_AI_WORKER|c|true|AIサービス個別スイッチ (INSTALL_AI_*) の一括既定値
INSTALL_AI_YOMITOKU|c|$INSTALL_AI_WORKER|OCRサービス rag-yomitoku (port 8601) を有効化
INSTALL_AI_FACE|c|$INSTALL_AI_WORKER|顔認識サービス rag-face (port 8602) を有効化
INSTALL_AI_CLIP|c|$INSTALL_AI_WORKER|CLIP埋め込みサービス rag-clip (port 8603) を有効化
INSTALL_AI_WHISPER|c|$INSTALL_AI_WORKER|文字起こしサービス rag-whisper (port 8604、要INSTALL_BACKEND。RAG_NODE_ROLE=ai では whisper_service だけを単体ビルドする)
INSTALL_OLLAMA|c|true|Ollama (チャット/キャプションLLM) をインストールするか
INSTALL_NVIDIA_CUDA_TOOLKIT|c|false|CUDA Toolkit をコンテナに導入するか
AUTHENTIK_IMAGE|c|ghcr.io/goauthentik/server:2026.5.2|Authentik サーバのコンテナイメージ (image:tag)
AUTHENTIK_OUTPOST_IMAGE|c|ghcr.io/goauthentik/ldap:2026.5.2|Authentik LDAP outpost のイメージ
AUTHENTIK_POSTGRES_IMAGE|c|docker.io/library/postgres:16-alpine|Authentik 用 PostgreSQL イメージ
AUTHENTIK_WAIT_TIMEOUT_SECONDS|c|900|Authentik 起動待ちのタイムアウト秒
QDRANT_IMAGE|c|docker.io/qdrant/qdrant:latest|Qdrant (ベクトルDB) のイメージ
COLLABORA_IMAGE|c|docker.io/collabora/code:latest|Collabora Online (Office編集) のイメージ
AUTHENTIK_BOOTSTRAP_USERNAME|c|akadmin|Authentik 初期管理者ユーザー名
AUTHENTIK_BOOTSTRAP_EMAIL|c|admin@example.com|Authentik 初期管理者メール
OIDC_APP_NAME|c|RAG System|Authentik に作る OIDC アプリ名
OIDC_CLIENT_ID|c|rag-system|OIDC クライアントID
OIDC_ADMIN_GROUP|c|RAG-Admin|管理者権限を与える Authentik グループ
OIDC_USER_GROUP|c|RAG-User|一般ユーザーの Authentik グループ
AUTHENTIK_LDAP_PROVIDER_NAME|c|RAG LDAP Provider|LDAP プロバイダ表示名
AUTHENTIK_LDAP_APP_NAME|c|RAG LDAP|LDAP アプリ表示名
AUTHENTIK_LDAP_OUTPOST_NAME|c|RAG LDAP Outpost|LDAP outpost 表示名
AUTHENTIK_LDAP_BASE_DN|cb|DC=rag,DC=local|LDAP ベースDN (sssd/SMB のID解決に使用)
AUTHENTIK_LDAP_UID_START|c|10000|LDAP が払い出す UID の開始値
AUTHENTIK_LDAP_GID_START|c|10000|LDAP が払い出す GID の開始値
AUTHENTIK_LDAP_BIND_USERNAME|c|ldap-bind|sssd が使う LDAP バインドユーザー
AUTHENTIK_LDAP_SEARCH_MODE|c|direct|LDAP 検索モード
AUTHENTIK_LDAP_BIND_MODE|c|direct|LDAP バインドモード
FS_API_PORT|cb|3000|バックエンド API のポート (コンテナ内)
FS_API_BIND_HOST|cb|127.0.0.1|バックエンド API のバインドアドレス
FS_MOUNT_POINT|cb|/mnt/rag|FUSE ファイルシステムのマウントポイント
FS_SYSTEM_CONFIG_DB|cb|$RAG_CONTAINER_DATA_DIR/system/system_config.db|システム設定 SQLite のパス
FS_BACKENDS|cb|!code|ストレージバックエンド定義 (JSON配列。既定はデータDir配下のobjectストア)
FS_AUTH_ENABLED|cb|true|認証を有効にするか (false は開発用)
FS_NO_AUTH_UID|cb|1000|認証無効時に使う UID
FS_AI_PROCESSING_ENABLED|cb|true|AI処理 (インデックス等) の全体スイッチ
FS_IMAGE_AI_PROCESSING_ENABLED|cb|true|画像のAI処理を有効にするか
FS_MEDIA_CONVERSION_ENABLED|cb|true|メディア変換 (動画/音声トランスコード) を有効にするか
FS_IMAGE_UPSCALE_ENABLED|cb|true|画像アップスケール機能を有効にするか
FS_EXTERNAL_SERVICES|cb||ビューアが外部ホストへ出るのを許可するかとその宛先 (JSON: enabled/drawioUrl/plantumlUrl/mapTileUrl/mapTileAttribution/soundfontUrl)。空=既定 (draw.io / plantuml.com / OpenStreetMap / WebAudioFont)。閉域網では {"enabled":false} にすると各ビューアが無言で失敗せず理由を表示する
FS_YOMITOKU_OCR_ENABLED|cb|true|Yomitoku OCR を有効にするか
FS_WHISPER_TRANSCRIPTION_ENABLED|cb|true|Whisper 文字起こしを有効にするか
FS_AUDIT_LEVEL|cb|write|FUSE 監査ログの粒度 (off / write=変更操作のみ / all=lookup・open・read・access も記録。all は読み取り 1 回ごとに 1 行増える)
FS_THUMBNAIL_WORKERS|cb||サムネイル生成の並列数 (空=自動)
FS_THUMBNAIL_FFMPEG_HWACCEL|cb|auto|ffmpeg HWアクセラレーション (auto/none/cuda/vaapi)
FS_PHOTO_EXPLORER_ENABLED|cba|true|写真エクスプローラ機能を有効にするか
PHOTO_FACE_DETECTION_ENABLED|cba|true|写真の顔検出を有効にするか
PHOTO_DERIVATIVE_GENERATION_ENABLED|cba|true|写真の派生画像 (プレビュー) 生成を有効にするか
PHOTO_HEIC_HIGH_QUALITY_ENABLED|cba|true|HEIC の高品質変換を有効にするか
PHOTO_PREVIEW_MAX_EDGE|cba|1280|プレビュー画像の最大辺ピクセル (SVG/PSD等のフォールバック用)
PHOTO_PREVIEW_WEBP_QUALITY|cba|80|プレビュー WebP の品質
PHOTO_PREVIEW_VIDEO_CRF|cba|80|動画プレビューの品質
PHOTO_SIMILARITY_DETECTION_ENABLED|cba|true|類似写真検出を有効にするか
PHOTO_VIDEO_ANALYSIS_ENABLED|cba|true|動画のフレーム解析を有効にするか
FS_ALLOW_SHARING|cb|true|ユーザー間共有を許可するか
FS_ALLOW_PUBLISHING|cb|true|外部公開リンクを許可するか
FS_SMB_ENABLED|cb|false|SMB (Samba) 共有を有効にするか
FS_SMB_SHARE_NAME|cb|rag|SMB 共有名
FS_DEFAULT_LANGUAGE|cb|ja|UI の既定言語
FS_OIDC_ADMIN_ROLES|cb|RAG-Admin|管理者とみなす OIDC ロール (カンマ区切り)
FS_COLLABORA_INTERNAL_URL|cb|http://127.0.0.1:${APP_SERVICE_PORT}|バックエンドから見た Collabora の入口URL
FS_COLLABORA_UPSTREAM_URL|cb|http://127.0.0.1:9980|cool.html 取得に使う Collabora 直結URL
FS_WOPI_CALLBACK_URL|cb|http://host.docker.internal:${APP_SERVICE_PORT}|Collabora からの WOPI コールバックURL
QDRANT_URL|cb|http://127.0.0.1:6333|Qdrant の接続URL
QDRANT_API_KEY|cb||Qdrant の APIキー (空=認証なし)
RAG_COLLECTION_NAME|cb|rag_units_v3|Qdrant のコレクション名
AI_WORKER_HOST|ca|127.0.0.1|AIサービス (yomitoku/face/clip) のバインドアドレス
AI_WORKER_PORT|ca|8000|AIサービスの既定ポート (通常はユニットごとの 8601-8603 が優先)
AI_WORKER_TORCH_INDEX_URL|c|auto|torch を取得する pip インデックス (auto=GPUから自動判定)
RAG_NATIVE_STACK_ROOT|cb|/opt/rag-system/native-stack|native-stack (プレビルドバイナリ+モデル) のルート
RAG_NATIVE_SOURCE_ROOT|cb|$RAG_NATIVE_STACK_ROOT/native|native ソースツリーの場所
RAG_NATIVE_BUILD_ROOT|cb|$RAG_NATIVE_STACK_ROOT/build|native ビルド作業ディレクトリ
RAG_NATIVE_WORK_ROOT|cb|$RAG_NATIVE_STACK_ROOT/work|native 一時作業ディレクトリ
RAG_NATIVE_BINARY_ROOT|cb|$RAG_NATIVE_STACK_ROOT/prebuilt-binaries|プレビルドバイナリのルート
WHISPER_CPP_BIN|cb|$RAG_NATIVE_BINARY_ROOT|whisper-cli の探索ルートまたはバイナリパス
WHISPER_CPP_MODEL|cb|$RAG_NATIVE_SOURCE_ROOT/whisper.cpp/models/ggml-large-v3-turbo.bin|Whisper モデルファイル
WHISPER_CPP_THREADS|cb|4|Whisper のスレッド数
WHISPER_CPP_MAX_LEN|cb|0|セグメント最大長 (0=無制限)
WHISPER_CPP_NO_GPU|cb|false|true で Whisper を CPU 強制
AI_IMAGE_UPSCALE_MODEL_ID|cb|caidas/swin2SR-lightweight-x2-64|UIで既定選択されるアップスケールモデル (IDは歴史的なHF名の固定カタログ6種。実行は realesrgan-ncnn-vulkan に対応付け。Anime x4 は xinntao/RealESRGAN_x4plus_anime_6B)
AI_IMAGE_UPSCALE_BINARY|cb|$RAG_CONTAINER_DATA_DIR/tools/realesrgan-ncnn-vulkan/realesrgan-ncnn-vulkan|realesrgan バイナリのパス
AI_IMAGE_UPSCALE_MODEL_DIR|cb|$RAG_CONTAINER_DATA_DIR/tools/realesrgan-ncnn-vulkan/models|realesrgan モデルディレクトリ
AI_IMAGE_UPSCALE_TILE_SIZES|cb|128,96,64|アップスケールのタイルサイズ候補
AI_IMAGE_UPSCALE_DEVICE_POLICY|cb|auto|アップスケールのデバイス選択ポリシー
AI_IMAGE_UPSCALE_ALLOW_CPU_FALLBACK|cb|false|GPU不可時に CPU で実行するか
AI_IMAGE_UPSCALE_JOB_RETENTION_SECONDS|cb|86400|アップスケールジョブの保持秒数
AI_IMAGE_UPSCALE_MAX_WORKERS|cb|1|アップスケールの並列数
LLAMA_CPP_BIN|cb|$RAG_NATIVE_BINARY_ROOT|llama.cpp バイナリの探索ルート
AI_EMBEDDING_NATIVE_BIN|cb||llama-embedding バイナリの明示パス (空=自動探索)
LLAMA_CPP_LIBRARY_PATH|c||llama.cpp 共有ライブラリの明示パス (空=自動)
LLAMA_CPP_EMBEDDING_SERVER_HOST|cb|127.0.0.1|埋め込みサーバのバインドアドレス
LLAMA_CPP_EMBEDDING_SERVER_PORT|cb|6900|埋め込みサーバのポート
LLAMA_CPP_EMBEDDING_SERVER_URL|cb|http://${LLAMA_CPP_EMBEDDING_SERVER_HOST}:${LLAMA_CPP_EMBEDDING_SERVER_PORT}|バックエンドから見た埋め込みサーバURL
AI_EMBEDDING_NATIVE_MODEL|cb|!code|埋め込みモデル (ローカル bge-m3 があればそれ、無ければ HF 参照)
AI_EMBEDDING_NATIVE_THREADS|cb|4|埋め込みサーバのスレッド数
AI_EMBEDDING_NATIVE_CONTEXT|cb|8192|埋め込みのコンテキスト長
AI_EMBEDDING_NATIVE_BATCH|cb|8192|埋め込みのバッチサイズ
AI_EMBEDDING_NATIVE_UBATCH|cb|8192|埋め込みのマイクロバッチサイズ
AI_EMBEDDING_NATIVE_GPU_LAYERS|cb|999|GPU に載せるレイヤ数 (999=全部)
AI_OCR_DEVICE|ca|auto|OCR のデバイス (auto/cuda/cpu)
AI_CHAT_IMAGE_INPUT_MODE|ca|auto|チャットへの画像入力モード
AI_VECTOR_SIZE|ca|1024|埋め込みベクトルの次元数
AI_YTDLP_ALLOW_PRIVATE_URLS|ca|false|yt-dlp でプライベートURLを許可するか
AI_AGENT_NATIVE_TOOLS|ca|auto|エージェントのネイティブツール使用 (auto/on/off)
AI_AGENT_STREAM_PROGRESS_TEXT|ca|true|エージェント進捗テキストのストリーム配信
AI_AGENT_STREAM_TOKEN_CHARS|ca|1|ストリームのトークン粒度 (文字数)
AI_CHAT_TRACE_ENABLED|cba|true|AIチャットのトレースログを有効にするか
AI_CHAT_TRACE_LOG_PATH|cba|ai_chat_trace.log|トレースログのパス
AI_CHAT_TRACE_INCLUDE_TEXT|cba|false|トレースに本文を含めるか
AI_CHAT_TRACE_PREVIEW_CHARS|cba|240|トレースのプレビュー文字数
AI_MCP_ENABLED|cba|true|MCP ツール連携を有効にするか
AI_MCP_CONFIG_JSON|cba|{}|MCP サーバ定義 (JSON文字列)
AI_MCP_CONFIG_PATH|cba||MCP サーバ定義ファイルのパス
AI_MCP_ROOTS_JSON|cba||MCP roots 定義 (JSON)
AI_MCP_TOOL_CACHE_SECONDS|cba|60|MCP ツール一覧のキャッシュ秒数
AI_MCP_TIMEOUT_SECONDS|cba|20|MCP 呼び出しのタイムアウト秒
AI_PHOTO_INDEX_QUEUE|cb|tasks:photo_index|写真インデックスのキュー名
SEARXNG_MCP_ENABLED|cba|true|SearXNG 検索ツールを有効にするか
SEARXNG_VERSION|ca|latest|SearXNG のイメージタグ
SEARXNG_HOST|ca|127.0.0.1|SearXNG のバインドアドレス
SEARXNG_PORT|ca|8080|SearXNG のポート
SEARXNG_BASE_URL|ca|http://127.0.0.1:${SEARXNG_PORT}/|SearXNG が自認する公開URL
SEARXNG_URL|cba|http://127.0.0.1:${SEARXNG_PORT}|バックエンドから見た SearXNG のURL
PHOTO_AI_DEVICE_POLICY|ca|auto|写真AI (face/clip) のデバイス選択ポリシー
PHOTO_IMAGE_EMBEDDING_MODEL|ca|openai/clip-vit-base-patch32|CLIP 埋め込みモデル
PHOTO_FACE_DET_SIZE|ca|640|顔検出の入力解像度
PHOTO_VIDEO_MAX_FRAMES|ca|3|動画から解析する最大フレーム数
AI_INDEX_REQUIRE_IDLE|cba|true|インデックスをアイドル時のみ実行するか
AI_INDEX_IDLE_GRACE_SECONDS|cba|30|アイドル判定の猶予秒
AI_INDEX_BACKEND_ACTIVITY_CHECK|ca|true|バックエンド活動状況をアイドル判定に含めるか
AI_INDEX_MAX_UNITS_PER_FILE|ca|2|1ファイルあたりの最大インデックスユニット数
AI_INDEX_MAX_IMAGE_PIXELS|cba|1572864|インデックス対象画像の最大ピクセル数
AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS|cba|60|動画インデックスのフレーム間隔秒
AI_INDEX_BATCH_SIZE|cb|128|インデックスバッチのサイズ
AI_INDEX_DEVICE_POLICY|cba|auto|インデックスAIのデバイス選択ポリシー
OLLAMA_VERSION|c||Ollama のバージョン固定 (空=最新)
OLLAMA_HOST|ca|127.0.0.1:11434|Ollama サーバのバインド (host:port)
OLLAMA_MODELS|ca|$RAG_CONTAINER_DATA_DIR/cache/ollama/models|Ollama モデルの保存先
OLLAMA_NO_CLOUD|ca|1|Ollama のクラウド機能を無効化
OLLAMA_BASE_URL|cba|http://127.0.0.1:11434|バックエンドから見た Ollama のURL
OLLAMA_CHAT_MODEL|cba|llama3.2:3b|チャットに使う Ollama モデル
OLLAMA_VISION_MODEL|cba|llava:7b|画像キャプション用ビジョンモデル
INTERNAL_BACKEND_API_URL|ca|http://127.0.0.1:3000/api/v1/internal|AIワーカーから見たバックエンド内部API
YOMITOKU_SERVICE_URL|cb|http://127.0.0.1:8601|OCRサービスのURL (リモートノード可)
FACE_SERVICE_URL|cb|http://127.0.0.1:8602|顔認識サービスのURL (リモートノード可)
CLIP_SERVICE_URL|cb|http://127.0.0.1:8603|CLIPサービスのURL (リモートノード可)
WHISPER_SERVICE_URL|cb|http://127.0.0.1:8604|文字起こしサービスのURL (リモートノード可)
SSSD_DOMAIN|c|authentik|sssd のドメイン名
SSSD_LDAP_URI|cb|ldap://127.0.0.1:389|sssd が参照する LDAP URI
SSSD_WAIT_TIMEOUT_SECONDS|c|900|sssd 起動待ちのタイムアウト秒
AUTHENTIK_BOOTSTRAP_PASSWORD|c|!secret:24|Authentik 初期管理者パスワード (自動生成)
AUTHENTIK_BOOTSTRAP_TOKEN|c|!secret:36|Authentik ブートストラップAPIトークン (自動生成)
AUTHENTIK_SECRET_KEY|c|!secret:60|Authentik のアプリ秘密鍵 (自動生成)
AUTHENTIK_PG_PASS|c|!secret:36|Authentik 用 PostgreSQL パスワード (自動生成)
OIDC_CLIENT_SECRET|c|!secret:36|OIDC クライアントシークレット (自動生成)
AUTHENTIK_LDAP_BIND_PASSWORD|c|!secret:24|LDAP バインドパスワード (自動生成)
FS_INTERNAL_API_TOKEN|cba|!secret:36|内部API共有トークン (X-Internal-Token、自動生成)
FS_WOPI_TOKEN_SECRET|cb|!secret:36|WOPI トークン署名鍵 (自動生成)
FS_SHARE_COOKIE_SECRET|cb|!secret:36|共有/公開ページのパスワード Cookie 署名鍵 (自動生成。未設定だと再起動ごとに再入力)
FS_COOKIE_KEY|cb|!secret:64|セッション Cookie の暗号鍵 (自動生成。未設定だとバックエンド再起動ごとに全員ログアウト)
FS_SESSION_MAX_AGE_SECONDS|cb|604800|ログインセッションの有効期間 (秒)。超えると再ログイン
FS_SESSION_GENERATION|cb||セッション世代文字列。値を変えると全ユーザーのセッションを一括失効できる
FS_WOPI_TOKEN_TTL_SECONDS|cb|28800|Collabora (WOPI) アクセストークンの有効期間 (秒)。編集セッション全体を覆う長さにする
FS_UPLOAD_SESSION_TTL_SECONDS|cb|86400|完了しないチャンクアップロードの一時ディレクトリを削除するまでの秒数
FS_UPLOAD_MAX_CHUNK_BYTES|cb|268435456|チャンクアップロード 1 チャンクの上限バイト数
FS_ARCHIVE_EXTRACT_MAX_BYTES|cb|268435456|アーカイブ内プレビューで展開する 1 エントリの上限バイト数 (zip bomb 対策)
SEARXNG_SECRET|ca|!secret:36|SearXNG のアプリ秘密鍵 (自動生成)

# --- 以下は生成ファイル内で専用ロジックが書き込む項目 (文書化のみ) ---
FS_COOKIE_SECURE|cb|!code|認証クッキーの Secure 属性 (空=APP_PUBLIC_URL が https なら true)
MALLOC_ARENA_MAX|x|2|ai-worker.env 固定値: glibc malloc アリーナ数制限 (メモリ解放のため)
FS_OIDC_ISSUER_URL|x|!code|backend.env 導出値: AUTHENTIK_PUBLIC_URL から生成
FS_OIDC_CLIENT_ID|x|!code|backend.env 導出値: OIDC_CLIENT_ID の別名
FS_OIDC_CLIENT_SECRET|x|!code|backend.env 導出値: OIDC_CLIENT_SECRET の別名
FS_OIDC_REDIRECT_URL|x|!code|backend.env 導出値: APP_PUBLIC_URL/api/auth/callback
AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR|x|/run/rag-system/native-backends/llama|backend.env 固定値: llama バックエンド状態ディレクトリ
GGML_BACKEND_STATE_DIR|x|/run/rag-system/native-backends/llama|backend.env 固定値: ggml バックエンド状態ディレクトリ
WHISPER_CPP_BACKEND_STATE_DIR|x|/run/rag-system/native-backends/whisper|backend.env 固定値: whisper バックエンド状態ディレクトリ
TABLE
}

# 表のデフォルトを未設定の変数へ適用する (: "${VAR:=default}" と同じ意味論)
apply_setting_defaults() {
  local name dests default desc
  while IFS='|' read -r name dests default desc; do
    [[ -z "$name" || "$name" == '#'* || "$dests" == *x* ]] && continue
    case "$default" in
      '!code') continue ;;
      '!secret:'*)
        if [[ -z "${!name:-}" ]]; then
          printf -v "$name" '%s' "$(rand_b64 "${default#*:}")"
        fi
        ;;
      *)
        if [[ -z "${!name:-}" ]]; then
          eval "printf -v $name '%s' \"$default\""
        fi
        ;;
    esac
  done < <(settings_table)
}

# 指定の書き込み先 (h/c/b/a) を持つ設定名を表の順で出力する
settings_for_dest() {
  local key="$1" name dests rest
  while IFS='|' read -r name dests rest; do
    [[ -z "$name" || "$name" == '#'* || "$dests" == *x* ]] && continue
    [[ "$dests" == *"$key"* ]] && printf '%s\n' "$name"
  done < <(settings_table)
}

# 自動生成される秘密 (!secret) の設定名一覧
settings_secret_names() {
  local name dests default rest
  while IFS='|' read -r name dests default rest; do
    [[ "$default" == '!secret:'* ]] && printf '%s\n' "$name"
  done < <(settings_table)
}

gpu_attach_plan_from_setting() {
  python3 - "$ENABLE_GPU" <<'PY'
import json
import re
import subprocess
import sys

raw = sys.argv[1].strip()
AUTO_SENTINEL = "__auto__"


def vendor_domain_from_card(card):
    vendor_id = str(card.get("vendor_id") or "").strip().lower()
    vendor_name = str(card.get("vendor") or "").strip().lower()

    if vendor_id == "10de" or "nvidia" in vendor_name:
        return "nvidia.com"
    if (
        vendor_id in {"1002", "1022"}
        or "advanced micro devices" in vendor_name
        or re.search(r"\bamd\b", vendor_name)
        or re.search(r"\bati\b", vendor_name)
    ):
        return "amd.com"
    if vendor_id == "8086" or "intel" in vendor_name:
        return "intel.com"
    return None


def auto_cdi_device_ids():
    try:
        resources = json.loads(subprocess.check_output(["lxc", "query", "/1.0/resources"], text=True))
    except Exception:
        raise SystemExit("ENABLE_GPU=auto requires lxc query /1.0/resources")

    gpus = resources.get("gpu")
    cards = gpus.get("cards") if isinstance(gpus, dict) else []
    devices = []
    seen = set()

    for card in cards:
        if not isinstance(card, dict):
            continue
        vendor_domain = vendor_domain_from_card(card)
        if not vendor_domain:
            vendor_label = card.get("vendor") or card.get("vendor_id") or "unknown"
            print(f"warning: skipping unsupported GPU vendor {vendor_label!r}", file=sys.stderr)
            continue

        device_id = f"{vendor_domain}/gpu=all"
        if device_id not in seen:
            seen.add(device_id)
            devices.append(device_id)

    return devices

def normalize_selector(value):
    if value is None:
        return None
    if isinstance(value, bool):
        return AUTO_SENTINEL if value else None
    if isinstance(value, int):
        return f"nvidia.com/gpu={value}"
    if isinstance(value, float):
        if value.is_integer():
            return f"nvidia.com/gpu={int(value)}"
        raise SystemExit("ENABLE_GPU must use whole numbers for GPU indexes")

    selector = str(value).strip()
    if not selector:
        return None

    lowered = selector.lower()
    if lowered in {"auto", "all", "true", "yes", "on"}:
        return AUTO_SENTINEL
    if lowered in {"false", "none", "off", "no"}:
        return None

    if selector.startswith("nvidia.com/gpu=GPU-"):
        return "nvidia.com/gpu=" + selector[len("nvidia.com/gpu=GPU-") :]
    if selector.startswith("GPU-"):
        return "nvidia.com/gpu=" + selector[len("GPU-") :]

    if selector.startswith(("nvidia.com/", "amd.com/", "intel.com/")):
        return selector

    if re.fullmatch(r"\d+", selector):
        return f"nvidia.com/gpu={selector}"

    return f"nvidia.com/gpu={selector}"

def extract_values(parsed):
    if isinstance(parsed, dict):
        if any(bool(parsed.get(key)) for key in ("all", "auto")):
            return [AUTO_SENTINEL]

        values = []
        for key in ("devices", "gpus", "gpu", "ids", "id"):
            value = parsed.get(key)
            if value is None:
                continue
            if isinstance(value, list):
                values.extend(value)
            else:
                values.append(value)

        if not values:
            if any(key in parsed for key in ("devices", "gpus", "gpu", "ids", "id")):
                return []
            raise SystemExit(
                "ENABLE_GPU JSON object must contain one of devices, gpus, gpu, ids, id, all, or auto"
            )
        return values

    if isinstance(parsed, list):
        return parsed

    return [parsed]

if not raw:
    sys.exit(0)

try:
    parsed = json.loads(raw)
except Exception as exc:
    if raw[:1] in "[{\"":
        raise SystemExit(f"ENABLE_GPU contains invalid JSON: {exc}") from exc
    if "," in raw:
        parsed = [part.strip() for part in raw.split(",") if part.strip()]
    else:
        parsed = raw

devices = []
seen = set()
auto_requested = False

for value in extract_values(parsed):
    selector = normalize_selector(value)
    if selector is None:
        continue
    if selector == AUTO_SENTINEL:
        auto_requested = True
        continue
    if selector not in seen:
        seen.add(selector)
        devices.append(selector)

if auto_requested:
    devices = auto_cdi_device_ids()

if not devices:
    sys.exit(0)

for device in devices:
    print(device)
PY
}

ensure_lxd_gpu_device() {
  local device_name="$1"
  local device_id="${2:-}"
  local current_type

  current_type="$(lxc config device get "$LXD_CONTAINER_NAME" "$device_name" type 2>/dev/null || true)"
  if [[ -n "$current_type" && "$current_type" != "gpu" ]]; then
    die "LXD device '$device_name' already exists as type '$current_type'; rename or remove it before enabling GPUs."
  fi

  if [[ -n "$current_type" ]]; then
    lxc config device remove "$LXD_CONTAINER_NAME" "$device_name" >/dev/null 2>&1 || true
  fi

  if [[ -n "$device_id" ]]; then
    lxc config device add "$LXD_CONTAINER_NAME" "$device_name" gpu gputype=physical id="$device_id" >/dev/null
  else
    lxc config device add "$LXD_CONTAINER_NAME" "$device_name" gpu gputype=physical >/dev/null
  fi
}

cleanup_lxd_gpu_devices_from() {
  local first_index="${1:-0}"
  local device_name
  local index

  if (( first_index <= 0 )); then
    lxc config device remove "$LXD_CONTAINER_NAME" gpu >/dev/null 2>&1 || true
    first_index=1
  fi

  for ((index = first_index; index <= 127; index++)); do
    device_name="gpu${index}"
    lxc config device remove "$LXD_CONTAINER_NAME" "$device_name" >/dev/null 2>&1 || true
  done
}

sync_lxd_gpu_devices() {
  local device_ids=("$@")
  local index device_name

  for index in "${!device_ids[@]}"; do
    if [[ "$index" == "0" ]]; then
      device_name="gpu"
    else
      device_name="gpu${index}"
    fi
    ensure_lxd_gpu_device "$device_name" "${device_ids[$index]}"
  done

  cleanup_lxd_gpu_devices_from "${#device_ids[@]}"
}

read_env_value() {
  local file="$1" key="$2"
  bash -c 'set -Eeuo pipefail; source "$1"; key="$2"; printf "%s" "${!key-}"' bash "$file" "$key"
}

upsert_env() {
  local file="$1" key="$2" value="$3" quoted awk_value tmp
  quoted="$(shell_quote "$value")"
  awk_value="${quoted//\\/\\\\}"
  tmp="$(mktemp)"
  if grep -Eq "^${key}=" "$file"; then
    awk -v key="$key" -v value="$awk_value" '
      $0 ~ "^" key "=" && !done { print key "=" value; done=1; next }
      { print }
    ' "$file" >"$tmp"
  else
    cat "$file" >"$tmp"
    printf '\n%s=%s\n' "$key" "$quoted" >>"$tmp"
  fi
  mv "$tmp" "$file"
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

upsert_proxy() {
  local container="$1" name="$2" listen_addr="$3" listen_port="$4" connect_port="$5"
  lxc config device remove "$container" "$name" >/dev/null 2>&1 || true
  lxc config device add "$container" "$name" proxy \
    "listen=tcp:${listen_addr}:${listen_port}" \
    "connect=tcp:127.0.0.1:${connect_port}" >/dev/null
}

ensure_config() {
  if [[ ! -f "$CONFIG_FILE" ]]; then
    if [[ "$DEV_MODE" == "true" ]]; then
      local base_config base_bind dev_container dev_bind dev_app_port dev_auth_port dev_app dev_auth
      base_config="${BASE_CONFIG_FILE:-rag-deploy.env}"
      if [[ -f "$base_config" ]]; then
        cp "$base_config" "$CONFIG_FILE"
      elif [[ -f "$SCRIPT_DIR/rag-deploy.env.example" ]]; then
        cp "$SCRIPT_DIR/rag-deploy.env.example" "$CONFIG_FILE"
      else
        die "Config file not found: $CONFIG_FILE"
      fi
      chmod 600 "$CONFIG_FILE" 2>/dev/null || true
      base_bind="$(read_env_value "$CONFIG_FILE" PUBLIC_BIND_ADDRESS || true)"
      base_bind="${base_bind:-100.89.33.65}"
      dev_container="${DEV_LXD_CONTAINER_NAME:-rag-system-dev}"
      dev_bind="${DEV_PUBLIC_BIND_ADDRESS:-$base_bind}"
      dev_app_port="${DEV_APP_SERVICE_PORT:-28080}"
      dev_auth_port="${DEV_AUTHENTIK_SERVICE_PORT:-29000}"
      dev_app="${DEV_APP_PUBLIC_URL:-http://${dev_bind}:${dev_app_port}}"
      dev_auth="${DEV_AUTHENTIK_PUBLIC_URL:-http://${dev_bind}:${dev_auth_port}}"
      upsert_env "$CONFIG_FILE" LXD_CONTAINER_NAME "$dev_container"
      upsert_env "$CONFIG_FILE" PUBLIC_BIND_ADDRESS "$dev_bind"
      upsert_env "$CONFIG_FILE" CONTAINER_TIMEZONE "Asia/Tokyo"
      upsert_env "$CONFIG_FILE" APP_SERVICE_PORT "$dev_app_port"
      upsert_env "$CONFIG_FILE" AUTHENTIK_SERVICE_PORT "$dev_auth_port"
      upsert_env "$CONFIG_FILE" APP_PUBLIC_URL "$dev_app"
      upsert_env "$CONFIG_FILE" AUTHENTIK_PUBLIC_URL "$dev_auth"
      upsert_env "$CONFIG_FILE" RECREATE_CONTAINER "${DEV_RECREATE_CONTAINER:-false}"
      upsert_env "$CONFIG_FILE" FS_INSTANCE_NAME "${DEV_FS_INSTANCE_NAME:-RAG System Dev}"
      if [[ -n "${DEV_RAG_DATA_DIR:-}" ]]; then
        upsert_env "$CONFIG_FILE" RAG_DATA_DIR "$DEV_RAG_DATA_DIR"
      fi
      log "Created dev config $CONFIG_FILE"
    elif [[ "$CONFIG_FILE" == *.toml && -f "$SCRIPT_DIR/rag-deploy.toml.example" ]]; then
      cp "$SCRIPT_DIR/rag-deploy.toml.example" "$CONFIG_FILE"
      chmod 600 "$CONFIG_FILE" 2>/dev/null || true
      log "Created $CONFIG_FILE from rag-deploy.toml.example"
      log "Edit $CONFIG_FILE if needed, then re-run ./async-setup.sh"
      exit 0
    elif [[ -f "$SCRIPT_DIR/rag-deploy.env.example" ]]; then
      cp "$SCRIPT_DIR/rag-deploy.env.example" "$CONFIG_FILE"
      chmod 600 "$CONFIG_FILE" 2>/dev/null || true
      log "Created $CONFIG_FILE from rag-deploy.env.example"
      log "Edit $CONFIG_FILE if needed, then re-run ./async-setup.sh"
      exit 0
    else
      die "Config file not found: $CONFIG_FILE"
    fi
  fi
}

require_tools() {
  command -v lxc >/dev/null 2>&1 || die "lxc command not found. Install/initialize LXD first."
  command -v tar >/dev/null 2>&1 || die "tar command not found."
  command -v curl >/dev/null 2>&1 || die "curl command not found."
}

ensure_native_stack_assets() {
  # native-stack (プレビルドバイナリ + モデル) は git 管理外。無ければ
  # GitHub Releases / Hugging Face から取得する。存在すれば何もしない。
  # AI ノードで whisper を置かないなら native-stack (llama.cpp/whisper.cpp) は不要。
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" && "$INSTALL_AI_WHISPER" != "true" ]]; then
    log "Skipping native-stack assets (AI node without whisper)"
    return 0
  fi
  "$SCRIPT_DIR/scripts/native-stack-dist.sh" ensure
}

ensure_web_assets() {
  # フロントエンドの大きなベンダリング済みランタイム (Scratch エディターなど) は
  # git 管理外。GitHub Releases から public/libs/ 配下へ展開する (冪等)。
  # ソースはコンテナへコピー/バインドされる前にここで揃えておく。
  [[ "${INSTALL_FRONTEND:-true}" == "true" ]] || return 0
  "$SCRIPT_DIR/scripts/web-assets-dist.sh" ensure
}

# CONFIG_FILE を読み込む。.env は source、.toml は tomllib で解釈する。
# TOML のセクションは整理用で、キー名がそのまま設定名 (settings_table 参照)。
# [env] セクションだけは特別で、表に無い環境変数を自由に伝搬させる逃げ道。
load_config_file() {
  if [[ "$CONFIG_FILE" == *.toml ]]; then
    command -v python3 >/dev/null 2>&1 || die "TOML 設定には python3 が必要です"
    local parsed table_file
    table_file="$(mktemp)"
    settings_table >"$table_file"
    parsed="$(python3 - "$CONFIG_FILE" "$table_file" <<'PY'
import difflib
import shlex
import sys
import tomllib

REMOVED = {
    'AUTHENTIK_TAG': 'AUTHENTIK_IMAGE にタグ込みで指定してください (例: ghcr.io/goauthentik/server:2026.5.6)',
}
known = set()
generated = set()
for line in open(sys.argv[2]):
    line = line.strip()
    if not line or line.startswith('#'):
        continue
    name, dests, _rest = line.split('|', 2)
    if 'x' in dests:
        generated.add(name)
    else:
        known.add(name)

with open(sys.argv[1], 'rb') as f:
    data = tomllib.load(f)

def flatten(mapping, prefix=()):
    for key, value in mapping.items():
        if isinstance(value, dict):
            yield from flatten(value, prefix + (key,))
        else:
            yield prefix, key, value

exports = []
extra = []
errors = []
for prefix, key, value in flatten(data):
    if isinstance(value, bool):
        value = 'true' if value else 'false'
    elif isinstance(value, (int, float)):
        value = str(value)
    elif not isinstance(value, str):
        errors.append(f"{key}: 配列/複合値は使えません (文字列で指定してください)")
        continue
    if prefix and prefix[0] == 'env':
        extra.append(key)
        exports.append(f"{key}={shlex.quote(value)}")
        continue
    if key in REMOVED:
        errors.append(f"{key}: 廃止されました -- {REMOVED[key]}")
        continue
    if key in generated:
        errors.append(f"{key}: 自動生成される値なので設定できません")
        continue
    if key not in known:
        hint = difflib.get_close_matches(key, known, n=1)
        suffix = f" (もしかして: {hint[0]} ?)" if hint else ""
        errors.append(f"{key}: 未知の設定です{suffix} -- 一覧は ./async-setup.sh settings")
        continue
    exports.append(f"{key}={shlex.quote(value)}")

if errors:
    for error in errors:
        print(f"CONFIG ERROR {error}", file=sys.stderr)
    raise SystemExit(1)

exports.append("RAG_EXTRA_ENV_VARS=" + shlex.quote(' '.join(extra)))
print('\n'.join(exports))
PY
    )" || { rm -f "$table_file"; die "TOML 設定の読み込みに失敗しました: $CONFIG_FILE"; }
    rm -f "$table_file"
    eval "$parsed"
    # 自動生成された秘密は TOML 本体ではなくサイドカー (.secrets.env) に永続化される
    local sidecar="${CONFIG_FILE%.toml}.secrets.env"
    if [[ -f "$sidecar" ]]; then
      # shellcheck disable=SC1090
      source "$sidecar"
    fi
  else
    # shellcheck disable=SC1090
    source "$CONFIG_FILE"
  fi
  : "${RAG_EXTRA_ENV_VARS:=}"
}

source_config() {
  load_config_file

  # --- 設定レジストリ表で !code の特殊デフォルト ---
  if [[ "$DEV_MODE" == "true" ]]; then
    : "${LXD_CONTAINER_NAME:=rag-system-dev}"
    : "${FS_INSTANCE_NAME:=RAG System Dev}"
  else
    : "${LXD_CONTAINER_NAME:=rag-system}"
    : "${FS_INSTANCE_NAME:=RAG System}"
  fi

  # AI 専用ノードの共有トークンは自動生成してはいけない: メインノードと同じ
  # 値でなければゲートウェイもサービスも全リクエストを拒否する。
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" && -z "${FS_INTERNAL_API_TOKEN:-}" ]]; then
    die "RAG_NODE_ROLE=ai では FS_INTERNAL_API_TOKEN が必須です。メインノードの <設定名>.secrets.env の値をこのノードの設定へコピーしてください"
  fi

  # 表のデフォルトを一括適用 (デフォルト値の定義は settings_table に一元化)
  apply_setting_defaults

  # 旧 .env 互換: AUTHENTIK_TAG は廃止 (AUTHENTIK_IMAGE にタグ込みで統一)。
  # タグ無し AUTHENTIK_IMAGE + AUTHENTIK_TAG の組み合わせだけ合成する。
  if [[ -n "${AUTHENTIK_TAG:-}" && "${AUTHENTIK_IMAGE##*/}" != *:* ]]; then
    AUTHENTIK_IMAGE="$AUTHENTIK_IMAGE:$AUTHENTIK_TAG"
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
      # バックエンドが居ないので AI ワーカーの設定逆引きを止める (env 既定値で動く)
      INTERNAL_BACKEND_API_URL=""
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
  # (AI ノードでは build_backend が whisper_service だけを単体ビルドする)
  if [[ "$INSTALL_AI_WHISPER" == "true" && "$INSTALL_BACKEND" != "true" && "$RAG_NODE_ROLE" != "ai" ]]; then
    log "WARNING: INSTALL_AI_WHISPER=true はバックエンドのビルド成果物が必要なため無効化します (INSTALL_BACKEND=false)"
    INSTALL_AI_WHISPER=false
  fi
  if [[ -z "${FS_BACKENDS:-}" ]]; then
    FS_BACKENDS="[{\"name\":\"\",\"backend_type\":\"object\",\"db_connection\":\"$RAG_CONTAINER_DATA_DIR/metadata/metadata.db\",\"storage_pools\":[{\"path\":\"$RAG_CONTAINER_DATA_DIR/files\",\"group\":\"default\"}]}]"
  fi
  if command -v python3 >/dev/null 2>&1; then
    local normalized_backends
    normalized_backends="$(
      python3 - "$FS_BACKENDS" <<'PY'
import json
import sys

try:
    backends = json.loads(sys.argv[1])
except json.JSONDecodeError as exc:
    raise SystemExit(f"FS_BACKENDS must be valid JSON: {exc}")
if not isinstance(backends, list):
    raise SystemExit("FS_BACKENDS must be a JSON array")
print(json.dumps(backends, separators=(",", ":")))
PY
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

persist_generated_secrets() {
  # 自動生成された秘密の永続先: .env はファイル本体、.toml はサイドカー
  # (TOML へ追記すると最後のセクションに紛れ込むため本体には書かない)
  local target="$CONFIG_FILE"
  if [[ "$CONFIG_FILE" == *.toml ]]; then
    target="${CONFIG_FILE%.toml}.secrets.env"
    if [[ ! -f "$target" ]]; then
      printf '# GENERATED by async-setup.sh -- %s 用の自動生成シークレット\n' "$CONFIG_FILE" >"$target"
      chmod 600 "$target"
    fi
  fi

  local key value quoted tmp
  while read -r key; do
    value="${!key}"
    quoted="$(shell_quote "$value")"
    if grep -Eq "^${key}=" "$target"; then
      if grep -Eq "^${key}=[[:space:]]*$" "$target"; then
        tmp="$(mktemp)"
        awk -v key="$key" -v value="$quoted" '
          $0 ~ "^" key "=" && !done { print key "=" value; done=1; next }
          { print }
        ' "$target" >"$tmp"
        mv "$tmp" "$target"
      fi
    else
      printf '\n%s=%s\n' "$key" "$quoted" >>"$target"
    fi
  done < <(settings_secret_names)

  chmod 600 "$target" 2>/dev/null || true
}

expected_ubuntu_version() {
  if [[ "$LXD_IMAGE" =~ ^ubuntu:([0-9]+\.[0-9]+)$ ]]; then
    printf '%s\n' "${BASH_REMATCH[1]}"
  fi
}

container_ubuntu_version() {
  lxc exec "$1" -- bash -lc ". /etc/os-release && printf '%s\n' \"\$VERSION_ID\"" 2>/dev/null || true
}

is_lxd_gpu_start_failure() {
  local start_output="${1:-}"
  local normalized

  normalized="${start_output,,}"
  [[ "$normalized" == *'failed to start device "gpu'* ||
     "$normalized" == *'failed to generate cdi spec'* ||
     "$normalized" == *'libcuda.so'* ||
     "$normalized" == *'libnvidia-ml.so'* ||
     "$normalized" == *'nvidia.com/gpu'* ]]
}

start_lxd_container_with_fallback() {
  local start_output_file start_rc start_output current_status

  current_status="$(
    lxc info "$LXD_CONTAINER_NAME" 2>/dev/null | awk -F': ' '/^Status:/ {print $2; exit}'
  )" || true
  if [[ "$current_status" == "RUNNING" ]]; then
    return 0
  fi

  start_output_file="$(mktemp)"
  if lxc start "$LXD_CONTAINER_NAME" >"$start_output_file" 2>&1; then
    rm -f "$start_output_file"
    return 0
  fi

  start_rc=$?
  start_output="$(<"$start_output_file")"

  if is_lxd_gpu_start_failure "$start_output"; then
    log "LXD GPU passthrough failed while starting '$LXD_CONTAINER_NAME'; retrying without GPU devices"
    tail -n 20 "$start_output_file" >&2 || true
    INSTALL_NVIDIA_CUDA_TOOLKIT=false
    lxc stop --force "$LXD_CONTAINER_NAME" >/dev/null 2>&1 || true
    cleanup_lxd_gpu_devices_from 0
    rm -f "$start_output_file"

    start_output_file="$(mktemp)"
    if lxc start "$LXD_CONTAINER_NAME" >"$start_output_file" 2>&1; then
      rm -f "$start_output_file"
      log "Started LXD container without GPU passthrough"
      return 0
    fi

    start_rc=$?
    log "LXD container failed to start even after removing GPU devices"
    tail -n 80 "$start_output_file" >&2 || true
    rm -f "$start_output_file"
    return "$start_rc"
  fi

  log "LXD container start failed"
  tail -n 80 "$start_output_file" >&2 || true
  rm -f "$start_output_file"
  return "$start_rc"
}

launch_container() {
  if lxc info "$LXD_CONTAINER_NAME" >/dev/null 2>&1; then
    if [[ "$RECREATE_CONTAINER" == "true" ]]; then
      log "Recreating existing LXD container: $LXD_CONTAINER_NAME"
      lxc delete --force "$LXD_CONTAINER_NAME"
    else
      local expected_version actual_version
      expected_version="$(expected_ubuntu_version)"
      actual_version="$(container_ubuntu_version "$LXD_CONTAINER_NAME")"
      if [[ -n "$expected_version" && -n "$actual_version" && "$actual_version" != "$expected_version" ]]; then
        die "Existing container '$LXD_CONTAINER_NAME' is Ubuntu $actual_version, but LXD_IMAGE requires Ubuntu $expected_version. Use another LXD_CONTAINER_NAME or set RECREATE_CONTAINER=true to replace it."
      fi
      log "Using existing LXD container: $LXD_CONTAINER_NAME"
      local container_start_rc
      if start_lxd_container_with_fallback; then
        :
      else
        container_start_rc=$?
        return "$container_start_rc"
      fi
    fi
  fi

  if ! lxc info "$LXD_CONTAINER_NAME" >/dev/null 2>&1; then
    log "Launching LXD container: $LXD_CONTAINER_NAME ($LXD_IMAGE)"
    lxc launch "$LXD_IMAGE" "$LXD_CONTAINER_NAME" \
      -c security.nesting=true \
      -c security.syscalls.intercept.mknod=true \
      -c security.syscalls.intercept.setxattr=true
  fi

  lxc config set "$LXD_CONTAINER_NAME" security.nesting true
  lxc config set "$LXD_CONTAINER_NAME" security.syscalls.intercept.mknod true
  lxc config set "$LXD_CONTAINER_NAME" security.syscalls.intercept.setxattr true
  lxc config device add "$LXD_CONTAINER_NAME" fuse unix-char path=/dev/fuse >/dev/null 2>&1 || true

  local gpu_plan_output gpu_device_ids gpu_device_id
  gpu_plan_output="$(gpu_attach_plan_from_setting)"
  if [[ -n "$gpu_plan_output" ]]; then
    mapfile -t gpu_device_ids <<<"$gpu_plan_output"
  else
    gpu_device_ids=()
  fi

  INSTALL_NVIDIA_CUDA_TOOLKIT=false
  for gpu_device_id in "${gpu_device_ids[@]}"; do
    if [[ "$gpu_device_id" == nvidia.com/gpu=* ]]; then
      INSTALL_NVIDIA_CUDA_TOOLKIT=true
      break
    fi
  done

  if (( ${#gpu_device_ids[@]} == 0 )); then
    lxc stop --force "$LXD_CONTAINER_NAME" >/dev/null 2>&1 || true
    cleanup_lxd_gpu_devices_from 0
    local container_start_rc
    if start_lxd_container_with_fallback; then
      return 0
    else
      container_start_rc=$?
      return "$container_start_rc"
    fi
  fi

  log "Adding GPU passthrough to LXD container"
  lxc stop --force "$LXD_CONTAINER_NAME" >/dev/null 2>&1 || true
  sync_lxd_gpu_devices "${gpu_device_ids[@]}"
  local container_start_rc
  if start_lxd_container_with_fallback; then
    return 0
  else
    container_start_rc=$?
    return "$container_start_rc"
  fi
}

wait_for_lxd_container_ready() {
  local attempt max_attempts
  max_attempts=180
  for attempt in $(seq 1 "$max_attempts"); do
    if lxc exec "$LXD_CONTAINER_NAME" -- true >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done

  log "LXD container did not become ready in time"
  lxc info "$LXD_CONTAINER_NAME" || true
  return 1
}

configure_lxd_data_mount() {
  if [[ "${RAG_DATA_DIR_HOST_MOUNT:-false}" != "true" ]]; then
    if lxc config device get "$LXD_CONTAINER_NAME" rag-data source >/dev/null 2>&1; then
      log "Removing host data mount; data will be kept inside LXD at $RAG_CONTAINER_DATA_DIR"
      lxc config device remove "$LXD_CONTAINER_NAME" rag-data >/dev/null
    fi
    return
  fi

  if ! mkdir -p "$RAG_DATA_DIR"; then
    die "Unable to create RAG_DATA_DIR '$RAG_DATA_DIR'. Create it manually and make it writable, for example: sudo mkdir -p '$RAG_DATA_DIR' && sudo chown \$(whoami) '$RAG_DATA_DIR'"
  fi

  local existing_source existing_path
  existing_source="$(lxc config device get "$LXD_CONTAINER_NAME" rag-data source 2>/dev/null || true)"
  existing_path="$(lxc config device get "$LXD_CONTAINER_NAME" rag-data path 2>/dev/null || true)"
  if [[ -n "$existing_source" || -n "$existing_path" ]]; then
    if [[ "$existing_source" == "$RAG_DATA_DIR" && "$existing_path" == "$RAG_CONTAINER_DATA_DIR" ]]; then
      log "Using existing RAG data mount: $RAG_DATA_DIR -> $RAG_CONTAINER_DATA_DIR"
      return
    fi
    log "Replacing existing RAG data mount: $existing_source -> $existing_path"
    lxc config device remove "$LXD_CONTAINER_NAME" rag-data >/dev/null
  fi

  log "Mounting RAG data directory into LXD: $RAG_DATA_DIR -> $RAG_CONTAINER_DATA_DIR"
  if ! lxc config device add "$LXD_CONTAINER_NAME" rag-data disk "source=$RAG_DATA_DIR" "path=$RAG_CONTAINER_DATA_DIR" shift=true >/dev/null 2>&1; then
    log "idmapped data mount failed; retrying without shift=true"
    lxc config device add "$LXD_CONTAINER_NAME" rag-data disk "source=$RAG_DATA_DIR" "path=$RAG_CONTAINER_DATA_DIR" >/dev/null
  fi
}

push_payload_support_files() {
  local tmpdir envfile install_script
  tmpdir="$(mktemp -d)"
  envfile="$tmpdir/rag-dev.env"
  install_script="$tmpdir/rag-container-install.sh"

  {
    printf '# GENERATED by async-setup.sh -- 手編集禁止 (設定は %s で行う)\n' "$CONFIG_FILE"
    local setting_name
    for setting_name in $(settings_for_dest c); do
      printf '%s=%s\n' "$setting_name" "${!setting_name@Q}"
    done
    for setting_name in $RAG_EXTRA_ENV_VARS; do
      printf '%s=%s\n' "$setting_name" "${!setting_name@Q}"
    done
    # コンテナ側の write_backend_env / write_ai_env が使う書き込みリスト
    printf 'RAG_BACKEND_ENV_VARS=%q\n' "$(settings_for_dest b | tr '\n' ' ')${RAG_EXTRA_ENV_VARS:+ $RAG_EXTRA_ENV_VARS}"
    printf 'RAG_AI_ENV_VARS=%q\n' "$(settings_for_dest a | tr '\n' ' ')${RAG_EXTRA_ENV_VARS:+ $RAG_EXTRA_ENV_VARS}"
  } >"$envfile"

  write_container_install_script "$install_script"

  lxc file push "$envfile" "$LXD_CONTAINER_NAME/root/rag-dev.env"
  lxc file push "$install_script" "$LXD_CONTAINER_NAME/root/rag-container-install.sh"
  lxc exec "$LXD_CONTAINER_NAME" -- rm -f /root/rag-system.tar.gz /root/rag-system.tar.gz.uploading
  rm -rf "$tmpdir"
}

build_and_push_payload_archive() {
  local tmpdir archive
  tmpdir="$(mktemp -d)"
  archive="$tmpdir/rag-system.tar.gz"

  log "Packing repository without host directory mounts"
  # Skip local scratch, test, and build artifacts that are not needed inside LXD.
  # apps/mobile-app is the Flutter client; it is built on dev machines, never
  # inside LXD, so it never needs to reach the container.
  tar -C "$SCRIPT_DIR" \
    --exclude='apps/mobile-app' \
    --exclude='*/.git' \
    --exclude='*/.code' \
    --exclude='*/.agent' \
    --exclude='*/test' \
    --exclude='native-stack/work' \
    --exclude='*/native-stack/work' \
    --exclude='native-stack/build' \
    --exclude='*/native-stack/build' \
    --exclude='native-stack/dist' \
    --exclude='*/native-stack/dist' \
    --exclude='.pnpm-store' \
    --exclude='node_modules' \
    --exclude='target' \
    --exclude='dist' \
    --exclude='rag-deploy.env' \
    --exclude='rag-dev.env' \
    --exclude='setup-run*.log' \
    --exclude='setup-*.log' \
    --exclude='参考資料' \
    -czf "$archive" .

  log "Pushing repository archive to LXD"
  lxc exec "$LXD_CONTAINER_NAME" -- rm -f /root/rag-system.tar.gz /root/rag-system.tar.gz.uploading
  lxc file push "$archive" "$LXD_CONTAINER_NAME/root/rag-system.tar.gz.uploading"
  lxc exec "$LXD_CONTAINER_NAME" -- mv /root/rag-system.tar.gz.uploading /root/rag-system.tar.gz
  rm -rf "$tmpdir"
}

ASYNC_LOG_DIR=""
ASYNC_TMUX_SESSION=""
ASYNC_JOB_NAMES=()
ASYNC_JOB_PIDS=()
ASYNC_JOB_PANES=()
ASYNC_VIEWER_PIDS=()

async_prepare_logs() {
  ASYNC_LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rag-system-setup-$(date +'%Y%m%d-%H%M%S').XXXXXX")"
  ASYNC_JOB_NAMES=()
  ASYNC_JOB_PIDS=()
  ASYNC_JOB_PANES=()
  ASYNC_VIEWER_PIDS=()
  ASYNC_TMUX_SESSION=""
  ln -sfn "$ASYNC_LOG_DIR" "${TMPDIR:-/tmp}/rag-system-setup-current"
  : >"$ASYNC_LOG_DIR/status.log"
  log "Parallel setup logs: $ASYNC_LOG_DIR"
}

async_job_log() {
  printf '%s/%s.log\n' "$ASYNC_LOG_DIR" "$1"
}

run_async_job() {
  local name="$1"
  shift
  local logfile statusfile pid
  logfile="$(async_job_log "$name")"
  statusfile="$ASYNC_LOG_DIR/${name}.status"
  ASYNC_JOB_NAMES+=("$name")

  (
    set -Eeuo pipefail
    ASYNC_JOB_NAME="$name"
    ASYNC_LOG_FILE="$logfile"
    ASYNC_STATUS_FILE="$statusfile"

    async_job_exit() {
      local rc="$?"
      local ended_ns elapsed_ns ended state
      ended_ns="$(now_ns)"
      elapsed_ns=$((ended_ns - ASYNC_JOB_STARTED_NS))
      ended="$(date +'%Y-%m-%dT%H:%M:%S%z')"
      if (( rc == 0 )); then
        state="completed"
      else
        state="failed"
      fi
      printf '\n[%s] job %s %s in %s (rc=%s)\n' "$ended" "$ASYNC_JOB_NAME" "$state" "$(format_duration_ns "$elapsed_ns")" "$rc"
      printf '%s\t%s\t%s\t%s\n' "$rc" "$ASYNC_JOB_STARTED_NS" "$ended_ns" "$elapsed_ns" >"$ASYNC_STATUS_FILE"
      printf '%s %s rc=%s duration=%s log=%s\n' "$ended" "$ASYNC_JOB_NAME" "$rc" "$(format_duration_ns "$elapsed_ns")" "$ASYNC_LOG_FILE" >>"$ASYNC_LOG_DIR/status.log"
    }
    trap async_job_exit EXIT

    ASYNC_JOB_STARTED_NS="$(now_ns)"
    printf '[%s] job %s started\n' "$(date +'%Y-%m-%dT%H:%M:%S%z')" "$ASYNC_JOB_NAME"
    "$@"
  ) >"$logfile" 2>&1 &
  pid="$!"
  ASYNC_JOB_PIDS+=("$pid")
  log "Started $name job (pid $pid, log $logfile)"
}

wait_for_async_status_files() {
  local name pending
  while :; do
    pending=0
    for name in "${ASYNC_JOB_NAMES[@]}"; do
      if [[ ! -f "$ASYNC_LOG_DIR/${name}.status" ]]; then
        pending=1
        break
      fi
    done
    (( pending == 0 )) && return 0
    sleep 1
  done
}

write_tmux_tail_script() {
  cat >"$ASYNC_LOG_DIR/tail-pane.sh" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
name="$1"
logfile="$2"
printf '\033]2;%s\033\\' "$name" 2>/dev/null || true
printf '[%s] %s\n' "$name" "$logfile"
while [[ ! -f "$logfile" ]]; do
  sleep 0.2
done
exec tail -n +1 -F "$logfile"
EOF
  chmod +x "$ASYNC_LOG_DIR/tail-pane.sh"
}

tmux_tail_command() {
  local name="$1"
  local cmd
  printf -v cmd '%q %q %q' "$ASYNC_LOG_DIR/tail-pane.sh" "$name" "$(async_job_log "$name")"
  printf '%s\n' "$cmd"
}

start_tmux_dashboard() {
  [[ "${ASYNC_SETUP_TMUX:-auto}" != "false" ]] || return 1
  [[ -t 1 ]] || return 1
  [[ -z "${TMUX:-}" || "${ASYNC_SETUP_TMUX:-auto}" == "force" ]] || return 1
  command -v tmux >/dev/null 2>&1 || return 1

  local index name cmd first pane_id
  ASYNC_TMUX_SESSION="rag-setup-$$"
  ASYNC_JOB_PANES=()
  write_tmux_tail_script
  tmux kill-session -t "$ASYNC_TMUX_SESSION" >/dev/null 2>&1 || true

  first=true
  for index in "${!ASYNC_JOB_NAMES[@]}"; do
    name="${ASYNC_JOB_NAMES[$index]}"
    cmd="$(tmux_tail_command "$name")"
    if [[ "$first" == "true" ]]; then
      pane_id="$(tmux new-session -d -P -F '#{pane_id}' -s "$ASYNC_TMUX_SESSION" -n "$name" "$cmd")" || return 1
      first=false
    else
      pane_id="$(tmux split-window -d -P -F '#{pane_id}' -t "${ASYNC_TMUX_SESSION}:0" "$cmd")" || return 1
      tmux select-layout -t "${ASYNC_TMUX_SESSION}:0" tiled >/dev/null || true
    fi
    ASYNC_JOB_PANES+=("$pane_id")
  done

  tmux set-option -t "$ASYNC_TMUX_SESSION" status-left ' rag async ' >/dev/null || true
  tmux set-option -t "$ASYNC_TMUX_SESSION" status-right ' %H:%M ' >/dev/null || true
  (
    declare -A seen_panes=()
    all_done=0
    index=""
    name=""
    pane=""
    statusfile=""
    while :; do
      all_done=1
      for index in "${!ASYNC_JOB_NAMES[@]}"; do
        name="${ASYNC_JOB_NAMES[$index]}"
        pane="${ASYNC_JOB_PANES[$index]}"
        statusfile="$ASYNC_LOG_DIR/${name}.status"
        if [[ -z "${seen_panes[$index]:-}" && -f "$statusfile" ]]; then
          tmux kill-pane -t "$pane" >/dev/null 2>&1 || true
          tmux select-layout -t "${ASYNC_TMUX_SESSION}:0" tiled >/dev/null 2>&1 || true
          seen_panes["$index"]=1
        fi
        if [[ -z "${seen_panes[$index]:-}" ]]; then
          all_done=0
        fi
      done
      (( all_done == 0 )) || break
      sleep 1
    done
    sleep 3
    tmux kill-session -t "$ASYNC_TMUX_SESSION" >/dev/null 2>&1 || true
  ) &

  log "Attaching tmux dashboard. Detach with Ctrl-b d to keep setup running in this console."
  tmux attach-session -t "$ASYNC_TMUX_SESSION" || true
  return 0
}

start_prefixed_log_viewer() {
  local name logfile viewer_pid index color reset
  local -a colors=(
    $'\033[38;5;39m'
    $'\033[38;5;208m'
    $'\033[38;5;45m'
    $'\033[38;5;213m'
    $'\033[38;5;82m'
    $'\033[38;5;220m'
  )
  reset=$'\033[0m'
  ASYNC_VIEWER_PIDS=()
  log "Streaming parallel logs with prefixes"
  for index in "${!ASYNC_JOB_NAMES[@]}"; do
    name="${ASYNC_JOB_NAMES[$index]}"
    logfile="$(async_job_log "$name")"
    color="${colors[$((index % ${#colors[@]}))]}"
    (
      viewer_pid="$BASHPID"
      while [[ ! -f "$logfile" ]]; do
        sleep 0.2
      done
      tail --pid="$viewer_pid" -n +1 -F "$logfile" 2>/dev/null | awk -v prefix="$name" -v color="$color" -v reset="$reset" '{printf "%s[%s]%s %s\n", color, prefix, reset, $0; fflush();}'
    ) &
    ASYNC_VIEWER_PIDS+=("$!")
  done
}

stop_prefixed_log_viewer() {
  if (( ${#ASYNC_VIEWER_PIDS[@]} == 0 )); then
    return 0
  fi
  kill "${ASYNC_VIEWER_PIDS[@]}" >/dev/null 2>&1 || true
  wait "${ASYNC_VIEWER_PIDS[@]}" >/dev/null 2>&1 || true
  ASYNC_VIEWER_PIDS=()
}

cleanup_async_view() {
  stop_prefixed_log_viewer
  if [[ -n "$ASYNC_TMUX_SESSION" ]] && command -v tmux >/dev/null 2>&1; then
    tmux kill-session -t "$ASYNC_TMUX_SESSION" >/dev/null 2>&1 || true
    ASYNC_TMUX_SESSION=""
  fi
}

abort_async_jobs() {
  local pid
  cleanup_async_view
  for pid in "${ASYNC_JOB_PIDS[@]}"; do
    kill "$pid" >/dev/null 2>&1 || true
  done
}

wait_async_jobs() {
  local index name pid logfile statusfile rc failed elapsed_ns
  failed=0
  for index in "${!ASYNC_JOB_PIDS[@]}"; do
    name="${ASYNC_JOB_NAMES[$index]}"
    pid="${ASYNC_JOB_PIDS[$index]}"
    logfile="$(async_job_log "$name")"
    statusfile="$ASYNC_LOG_DIR/${name}.status"
    elapsed_ns=""
    if wait "$pid"; then
      if [[ -f "$statusfile" ]]; then
        IFS=$'\t' read -r _ _ _ elapsed_ns <"$statusfile" || true
      fi
      if [[ -n "${elapsed_ns:-}" ]]; then
        log "$name job completed in $(format_duration_ns "$elapsed_ns")"
      else
        log "$name job completed"
      fi
    else
      rc="$?"
      failed=1
      if [[ -f "$statusfile" ]]; then
        IFS=$'\t' read -r _ _ _ elapsed_ns <"$statusfile" || true
      fi
      if [[ -n "${elapsed_ns:-}" ]]; then
        log "$name job failed after $(format_duration_ns "$elapsed_ns") with exit code $rc. Last 80 log lines:"
      else
        log "$name job failed with exit code $rc. Last 80 log lines:"
      fi
      tail -n 80 "$logfile" >&2 || true
      abort_async_jobs
      break
    fi
  done

  if (( failed != 0 )); then
    log "Parallel setup failed. Full logs are in $ASYNC_LOG_DIR"
    return 1
  fi

  log "Parallel setup jobs completed"
}

run_payload_parallel_phase() {
  local rc
  local job_names
  rc=0
  job_names=(
    container-bootstrap
    payload-archive
  )

  log "Launching ${#job_names[@]} parallel bootstrap jobs: ${job_names[*]}"

  async_prepare_logs
  run_async_job container-bootstrap run_install_bootstrap
  run_async_job payload-archive build_and_push_payload_archive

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

write_container_install_script() {
  local out="$1"
  cat >"$out" <<'INSTALL'
#!/usr/bin/env bash
set -Eeuo pipefail

log() {
  printf '\n[container %s] %s\n' "$(date +'%H:%M:%S')" "$*"
}

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

now_ns() {
  date +%s%N
}

format_duration_ns() {
  local ns="${1:-0}"
  local total_ms=$(( (ns + 500000) / 1000000 ))
  local hours=$(( total_ms / 3600000 ))
  local minutes=$(( (total_ms / 60000) % 60 ))
  local seconds=$(( (total_ms / 1000) % 60 ))
  local millis=$(( total_ms % 1000 ))

  if (( hours > 0 )); then
    printf '%dh %02dm %02d.%03ds' "$hours" "$minutes" "$seconds" "$millis"
  elif (( minutes > 0 )); then
    printf '%dm %02d.%03ds' "$minutes" "$seconds" "$millis"
  else
    printf '%d.%03ds' "$seconds" "$millis"
  fi
}

run_timed_step() {
  local label="$1"
  shift
  local started_ns ended_ns elapsed_ns rc

  started_ns="$(now_ns)"
  if "$@"; then
    rc=0
  else
    rc=$?
  fi
  ended_ns="$(now_ns)"
  elapsed_ns=$((ended_ns - started_ns))

  if (( rc == 0 )); then
    log "$label completed in $(format_duration_ns "$elapsed_ns")"
  else
    log "$label failed after $(format_duration_ns "$elapsed_ns") (rc=$rc)"
  fi

  return "$rc"
}

  export DEBIAN_FRONTEND=noninteractive
  set -a
  source /root/rag-dev.env
  set +a

INSTALL_PHASE="all"
if [[ $# -gt 0 ]]; then
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --phase)
        [[ $# -ge 2 ]] || die "--phase requires a value"
        INSTALL_PHASE="$2"
        shift 2
        ;;
      --phase=*)
        INSTALL_PHASE="${1#*=}"
        shift
        ;;
      -h|--help)
        cat <<'EOF'
Usage: rag-container-install.sh [--phase bootstrap|workers|all]
EOF
        exit 0
        ;;
      *)
        die "Unknown argument: $1"
        ;;
    esac
  done
fi

case "$INSTALL_PHASE" in
  bootstrap|workers|all) ;;
  *) die "Unsupported install phase: $INSTALL_PHASE" ;;
esac

  : "${INSTALL_NVIDIA_CUDA_TOOLKIT:=false}"
  : "${AI_PHOTO_INDEX_QUEUE:=tasks:photo_index}"
  : "${SSSD_WAIT_TIMEOUT_SECONDS:=900}"
  : "${CONTAINER_TIMEZONE:=UTC}"
  [[ "$SSSD_WAIT_TIMEOUT_SECONDS" =~ ^[0-9]+$ ]] || die "SSSD_WAIT_TIMEOUT_SECONDS must be numeric seconds: $SSSD_WAIT_TIMEOUT_SECONDS"

url_host() {
  python3 - "$1" <<'PY'
from urllib.parse import urlparse
import sys
print(urlparse(sys.argv[1]).hostname or "")
PY
}

url_hostport() {
  python3 - "$1" <<'PY'
from urllib.parse import urlparse
import sys
parsed = urlparse(sys.argv[1])
print(parsed.netloc or "")
PY
}

url_scheme() {
  python3 - "$1" <<'PY'
from urllib.parse import urlparse
import sys
print(urlparse(sys.argv[1]).scheme or "http")
PY
}

escape_regex() {
  python3 - "$1" <<'PY'
import re, sys
print(re.escape(sys.argv[1]))
PY
}

ensure_apt_fast() {
  if command -v apt-fast >/dev/null 2>&1; then
    return 0
  fi

  log "Bootstrapping apt-fast from the official PPA"
  if ! command -v curl >/dev/null 2>&1 || ! command -v gpg >/dev/null 2>&1; then
    log "Installing bootstrap packages required for apt-fast"
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl gnupg lsb-release
  fi

  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0xBC5934FD3DEBD4DAEA544F791E2824A7F22B44BD" \
    | gpg --dearmor -o /etc/apt/keyrings/apt-fast.gpg
  . /etc/os-release
  cat >/etc/apt/sources.list.d/apt-fast.sources <<EOF
Types: deb
URIs: https://ppa.launchpadcontent.net/apt-fast/stable/ubuntu/
Suites: ${VERSION_CODENAME}
Components: main
Signed-By: /etc/apt/keyrings/apt-fast.gpg
EOF

  if command -v debconf-set-selections >/dev/null 2>&1; then
    printf '%s\n' \
      'debconf apt-fast/maxdownloads string 16' \
      'debconf apt-fast/dlflag boolean true' \
      'debconf apt-fast/aptmanager string apt-get' \
      | debconf-set-selections
  fi

  apt-get update
  if ! DEBIAN_FRONTEND=noninteractive apt-get install -y apt-fast; then
    log "apt-fast bootstrap failed; falling back to apt-get"
    return 1
  fi
}

apt_fast_update() {
  if command -v apt-fast >/dev/null 2>&1; then
    apt-fast update
  else
    apt-get update
  fi
}

apt_fast_install() {
  if command -v apt-fast >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-fast install -y "$@"
  else
    DEBIAN_FRONTEND=noninteractive apt-get install -y "$@"
  fi
}

install_base_packages() {
  log "Installing base packages with apt-fast"
  ensure_apt_fast || true
  apt_fast_update
  apt_fast_install \
    ca-certificates curl gnupg lsb-release jq python3 python3-venv python3-pip python3-requests \
    nodejs npm \
    build-essential pkg-config cmake ninja-build python3-dev libssl-dev libxml2-dev libxslt1-dev zlib1g-dev git \
    ffmpeg exiftool imagemagick heif-thumbnailer libjxr-tools libheif-plugin-libde265 poppler-utils libreoffice unoconv \
    va-driver-all vainfo \
    fuse3 sssd sssd-ldap ldap-utils caddy tmux samba \
    libgl1 libglib2.0-0 libvulkan1 libvulkan-dev mesa-vulkan-drivers vulkan-tools glslc spirv-headers libgomp1 tzdata
}

# yt-dlp は apt ではなく pip で入れる。apt 版はディストリのリリースに追従するだけで
# YouTube 側の仕様変更に間に合わないため、専用 venv に入れて systemd timer で
# 毎日 `pip install -U yt-dlp` を回す。backend は PATH 上の `yt-dlp` を起動するので
# venv の実体を /usr/local/bin にシンボリックリンクする。
YTDLP_VENV_DIR=/var/lib/rag-system/yt-dlp-venv
YTDLP_UPDATE_UNIT=rag-ytdlp-update

install_yt_dlp() {
  log "Installing yt-dlp into dedicated venv via pip ($YTDLP_VENV_DIR)"

  # 旧手順で入った apt 版が残っていると /usr/bin/yt-dlp が混乱の元になるので外す。
  if dpkg -s yt-dlp >/dev/null 2>&1; then
    log "Removing apt-installed yt-dlp (replaced by pip venv)"
    DEBIAN_FRONTEND=noninteractive apt-get remove -y yt-dlp >/dev/null 2>&1 || true
  fi

  if [[ ! -x "$YTDLP_VENV_DIR/bin/python" ]]; then
    rm -rf "$YTDLP_VENV_DIR"
    python3 -m venv "$YTDLP_VENV_DIR"
  fi
  "$YTDLP_VENV_DIR/bin/python" -m pip install --quiet --upgrade pip wheel setuptools
  # [default] extras = apt 版が依存で引いていた brotli/certifi/mutagen/pycryptodomex/
  # requests/urllib3/websockets 相当。素の yt-dlp だけだと一部サイトで劣化する。
  "$YTDLP_VENV_DIR/bin/python" -m pip install --quiet --upgrade "yt-dlp[default]"
  ln -snf "$YTDLP_VENV_DIR/bin/yt-dlp" /usr/local/bin/yt-dlp
  log "yt-dlp $("$YTDLP_VENV_DIR/bin/yt-dlp" --version 2>/dev/null || echo unknown) installed"

  cat >"/etc/systemd/system/${YTDLP_UPDATE_UNIT}.service" <<EOF
[Unit]
Description=RAG System yt-dlp self-update (pip install -U yt-dlp)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
# pip が失敗しても既存の yt-dlp は残る。unit は failed になるが timer は翌日また回る。
ExecStart=${YTDLP_VENV_DIR}/bin/python -m pip install --quiet --no-cache-dir --upgrade "yt-dlp[default]"
ExecStart=${YTDLP_VENV_DIR}/bin/yt-dlp --version
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ReadWritePaths=${YTDLP_VENV_DIR}
ProtectHome=read-only
EOF

  # 毎日早朝に更新。停止中に過ぎた分は次回起動時に追いつく (Persistent)。
  # インストール直後は最新なので、起動直後の即時実行は入れない。
  cat >"/etc/systemd/system/${YTDLP_UPDATE_UNIT}.timer" <<EOF
[Unit]
Description=Daily yt-dlp self-update

[Timer]
OnCalendar=*-*-* 04:00:00
RandomizedDelaySec=30min
Persistent=true
Unit=${YTDLP_UPDATE_UNIT}.service

[Install]
WantedBy=timers.target
EOF

  systemctl daemon-reload
  systemctl enable --now "${YTDLP_UPDATE_UNIT}.timer" >/dev/null
}

install_nvidia_cuda_toolkit() {
  log "Using bundled CUDA runtime from prebuilt llama.cpp/whisper.cpp binaries; no apt install needed"
  return 0
}

configure_timezone() {
  local timezone="${CONTAINER_TIMEZONE:-UTC}"
  local zoneinfo="/usr/share/zoneinfo/$timezone"

  if [[ ! -e "$zoneinfo" ]]; then
    die "Unknown CONTAINER_TIMEZONE '$timezone'; expected a valid zoneinfo path under /usr/share/zoneinfo"
  fi

  ln -snf "$zoneinfo" /etc/localtime
  printf '%s\n' "$timezone" >/etc/timezone
  export TZ="$timezone"
}

install_docker() {
  if command -v docker >/dev/null 2>&1; then
    log "Docker already installed"
    return
  fi
  log "Installing Docker Engine from official apt repository with apt-fast"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt_fast_update
  apt_fast_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
}

install_rust() {
  if command -v cargo >/dev/null 2>&1; then
    return
  fi
  log "Installing latest Rust toolchain"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
}

frontend_pnpm_version() {
  python3 - <<'PY'
import json
from pathlib import Path

pkg = json.loads(Path("/opt/rag-system/apps/frontend-web/package.json").read_text())
manager = pkg.get("packageManager", "pnpm@10.30.1")
print(manager.split("@", 1)[1] if manager.startswith("pnpm@") else "10.30.1")
PY
}

install_frontend_toolchain() {
  [[ "$INSTALL_FRONTEND" == "true" ]] || return 0
  local node_major pnpm_version
  node_major="$(node -p 'Number(process.versions.node.split(".")[0])')"
  if [[ "$node_major" -lt 20 ]]; then
    die "Node.js 20 or newer is required for frontend; found $(node --version)"
  fi
  pnpm_version="$(frontend_pnpm_version)"
  if ! command -v pnpm >/dev/null 2>&1 || [[ "$(pnpm --version)" != "$pnpm_version" ]]; then
    log "Installing pnpm $pnpm_version"
    npm install -g "pnpm@${pnpm_version}"
  fi
}

wait_for_repo_archive() {
  while [[ ! -s /root/rag-system.tar.gz ]]; do
    sleep 1
  done
}

unpack_repo() {
  log "Waiting for repository archive"
  wait_for_repo_archive
  log "Unpacking application into /opt/rag-system"
  rm -rf /opt/rag-system
  mkdir -p /opt/rag-system /var/lib/rag-system/files "$FS_MOUNT_POINT" /etc/rag-system
  tar -xzf /root/rag-system.tar.gz -C /opt/rag-system
}

prepare_data_dirs() {
  log "Preparing persistent data directories under $RAG_CONTAINER_DATA_DIR"
  mkdir -p \
    "$RAG_CONTAINER_DATA_DIR/files" \
    "$RAG_CONTAINER_DATA_DIR/metadata" \
    "$RAG_CONTAINER_DATA_DIR/system" \
    "$RAG_CONTAINER_DATA_DIR/qdrant" \
    "$RAG_CONTAINER_DATA_DIR/search/searxng/core-data" \
    "$RAG_CONTAINER_DATA_DIR/search/searxng/valkey-data" \
    "$RAG_CONTAINER_DATA_DIR/identity/postgresql" \
    "$RAG_CONTAINER_DATA_DIR/identity/data" \
    "$RAG_CONTAINER_DATA_DIR/identity/certs" \
    "$RAG_CONTAINER_DATA_DIR/identity/templates" \
    "$RAG_CONTAINER_DATA_DIR/tools/realesrgan-ncnn-vulkan" \
    "$RAG_CONTAINER_DATA_DIR/cache/ollama/models"
}

write_support_compose() {
  log "Writing support-services Docker Compose"
  mkdir -p /opt/rag-system/deploy/support-services
  local qdrant_volume searxng_core_volume searxng_valkey_volume
  local authentik_db_volume authentik_data_volume authentik_certs_volume authentik_templates_volume
  local searxng_config_dir searxng_settings_path
  qdrant_volume="$RAG_CONTAINER_DATA_DIR/qdrant:/qdrant/storage"
  searxng_core_volume="$RAG_CONTAINER_DATA_DIR/search/searxng/core-data:/var/cache/searxng"
  searxng_valkey_volume="$RAG_CONTAINER_DATA_DIR/search/searxng/valkey-data:/data"
  authentik_db_volume="$RAG_CONTAINER_DATA_DIR/identity/postgresql:/var/lib/postgresql/data"
  authentik_data_volume="$RAG_CONTAINER_DATA_DIR/identity/data:/data"
  authentik_certs_volume="$RAG_CONTAINER_DATA_DIR/identity/certs:/certs"
  authentik_templates_volume="$RAG_CONTAINER_DATA_DIR/identity/templates:/templates"
  searxng_config_dir="/opt/rag-system/deploy/support-services/searxng/core-config"
  searxng_settings_path="$searxng_config_dir/settings.yml"
  mkdir -p "$searxng_config_dir"
  cat >"$searxng_settings_path" <<EOF
use_default_settings: true

search:
  formats:
    - html
    - json

doi_resolvers:
  oadoi.org: 'https://oadoi.org/'
  doi.org: 'https://doi.org/'
  sci-hub.se: 'https://sci-hub.se/'
  sci-hub.st: 'https://sci-hub.st/'
  sci-hub.ru: 'https://sci-hub.ru/'

default_doi_resolver: "oadoi.org"

server:
  port: ${SEARXNG_PORT}
  bind_address: "0.0.0.0"
  base_url: "${SEARXNG_BASE_URL}"
  limiter: false
  public_instance: false
  secret_key: "${SEARXNG_SECRET}"

valkey:
  url: "valkey://valkey:6379/0"
EOF
  cat >/opt/rag-system/deploy/support-services/docker-compose.yml <<EOF
services:
  qdrant:
    image: ${QDRANT_IMAGE}
    restart: unless-stopped
    ports:
      - "127.0.0.1:6333:6333"
    volumes:
      - "${qdrant_volume}"

  core:
    container_name: searxng-core
    image: docker.io/searxng/searxng:${SEARXNG_VERSION}
    restart: unless-stopped
    ports:
      - "127.0.0.1:${SEARXNG_PORT}:${SEARXNG_PORT}"
    volumes:
      - "${searxng_config_dir}:/etc/searxng"
      - "${searxng_core_volume}"

  valkey:
    container_name: searxng-valkey
    image: docker.io/valkey/valkey:9-alpine
    command: valkey-server --save 30 1 --loglevel warning
    restart: unless-stopped
    volumes:
      - "${searxng_valkey_volume}"

  collabora:
    image: ${COLLABORA_IMAGE}
    restart: unless-stopped
    ports:
      - "127.0.0.1:9980:9980"
    extra_hosts:
      # Lets Collabora reach the app entry point (Caddy) for WOPI callbacks.
      - "host.docker.internal:host-gateway"
    environment:
      # Collabora is only reachable via loopback and every WOPI request is
      # validated by the backend (JWT), so trust any WOPI host. This keeps the
      # office feature working no matter which host name the app is published
      # under, without maintaining alias groups per deployment.
      domain: '.*'
      extra_params: "--o:ssl.enable=false --o:ssl.termination=true"
      dictionaries: "en_US ja"

  authentik-postgresql:
    image: ${AUTHENTIK_POSTGRES_IMAGE}
    restart: unless-stopped
    environment:
      POSTGRES_DB: authentik
      POSTGRES_USER: authentik
      POSTGRES_PASSWORD: ${AUTHENTIK_PG_PASS}
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -d \$\${POSTGRES_DB} -U \$\${POSTGRES_USER}"]
      interval: 30s
      timeout: 5s
      retries: 5
      start_period: 20s
    volumes:
      - "${authentik_db_volume}"

  authentik-server:
    image: ${AUTHENTIK_IMAGE}
    command: server
    restart: unless-stopped
    depends_on:
      authentik-postgresql:
        condition: service_healthy
    ports:
      - "127.0.0.1:9000:9000"
      - "127.0.0.1:9443:9443"
    environment:
      AUTHENTIK_POSTGRESQL__HOST: authentik-postgresql
      AUTHENTIK_POSTGRESQL__NAME: authentik
      AUTHENTIK_POSTGRESQL__USER: authentik
      AUTHENTIK_POSTGRESQL__PASSWORD: ${AUTHENTIK_PG_PASS}
      AUTHENTIK_SECRET_KEY: ${AUTHENTIK_SECRET_KEY}
      AUTHENTIK_BOOTSTRAP_USERNAME: ${AUTHENTIK_BOOTSTRAP_USERNAME}
      AUTHENTIK_BOOTSTRAP_EMAIL: ${AUTHENTIK_BOOTSTRAP_EMAIL}
      AUTHENTIK_BOOTSTRAP_PASSWORD: ${AUTHENTIK_BOOTSTRAP_PASSWORD}
      AUTHENTIK_BOOTSTRAP_TOKEN: ${AUTHENTIK_BOOTSTRAP_TOKEN}
    shm_size: 512mb
    volumes:
      - "${authentik_data_volume}"
      - "${authentik_templates_volume}"

  authentik-worker:
    image: ${AUTHENTIK_IMAGE}
    command: worker
    user: root
    restart: unless-stopped
    depends_on:
      authentik-postgresql:
        condition: service_healthy
    environment:
      AUTHENTIK_POSTGRESQL__HOST: authentik-postgresql
      AUTHENTIK_POSTGRESQL__NAME: authentik
      AUTHENTIK_POSTGRESQL__USER: authentik
      AUTHENTIK_POSTGRESQL__PASSWORD: ${AUTHENTIK_PG_PASS}
      AUTHENTIK_SECRET_KEY: ${AUTHENTIK_SECRET_KEY}
      AUTHENTIK_BOOTSTRAP_USERNAME: ${AUTHENTIK_BOOTSTRAP_USERNAME}
      AUTHENTIK_BOOTSTRAP_EMAIL: ${AUTHENTIK_BOOTSTRAP_EMAIL}
      AUTHENTIK_BOOTSTRAP_PASSWORD: ${AUTHENTIK_BOOTSTRAP_PASSWORD}
      AUTHENTIK_BOOTSTRAP_TOKEN: ${AUTHENTIK_BOOTSTRAP_TOKEN}
    shm_size: 512mb
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - "${authentik_data_volume}"
      - "${authentik_certs_volume}"
      - "${authentik_templates_volume}"
EOF
}

start_support_services() {
  log "Starting Qdrant, SearXNG, Collabora, and Authentik"
  docker compose -p ragstack -f /opt/rag-system/deploy/support-services/docker-compose.yml pull
  docker compose -p ragstack -f /opt/rag-system/deploy/support-services/docker-compose.yml up -d
}

configure_authentik() {
  log "Configuring Authentik OIDC, LDAP provider, groups, role, and outpost"
  python3 <<'PY'
import json
import os
import time
from urllib.parse import urljoin

import requests

base = "http://127.0.0.1:9000/api/v3/"
token = os.environ["AUTHENTIK_BOOTSTRAP_TOKEN"]
headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}

def api(method, path, **kwargs):
    url = urljoin(base, path.lstrip("/"))
    response = requests.request(method, url, headers=headers, timeout=30, **kwargs)
    if response.status_code >= 400:
        raise SystemExit(f"{method} {path} failed: {response.status_code} {response.text}")
    if response.text:
        return response.json()
    return None

def wait_ready():
    wait_timeout_seconds = int(os.environ.get("AUTHENTIK_WAIT_TIMEOUT_SECONDS", "900"))
    wait_attempts = max(1, (wait_timeout_seconds + 1) // 2)
    last_status = None
    last_error = None
    for _ in range(wait_attempts):
        try:
            response = requests.get(urljoin(base, "core/users/me/"), headers=headers, timeout=5)
            last_status = response.status_code
            if response.status_code == 200:
                return
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"
        time.sleep(2)

    details = []
    if last_status is not None:
        details.append(f"last_status={last_status}")
    if last_error:
        details.append(f"last_error={last_error}")
    suffix = f" ({'; '.join(details)})" if details else ""
    raise SystemExit(f"Authentik API did not become ready within {wait_timeout_seconds}s{suffix}")

def list_all(path, params=None):
    params = dict(params or {})
    params.setdefault("page_size", 100)
    results = []
    next_url = path
    while next_url:
        data = api("GET", next_url, params=params if next_url == path else None)
        results.extend(data.get("results", []))
        next_url = data.get("pagination", {}).get("next")
        if next_url and next_url.startswith(base):
            next_url = next_url[len(base):]
        params = None
    return results

def find_one(path, key, value):
    if key == "slug":
        direct_url = urljoin(base, f"{path.strip('/')}/{value}/")
        response = requests.get(direct_url, headers=headers, timeout=10)
        if response.status_code == 200:
            return response.json()
    for item in list_all(path, {"search": value}):
        if item.get(key) == value:
            return item
    for item in list_all(path):
        if item.get(key) == value:
            return item
    return None

def ensure_obj(list_path, create_path, key, value, payload, patch_path=None):
    existing = find_one(list_path, key, value)
    if existing:
        obj_id = existing.get("pk") or existing.get("uuid") or existing.get("slug")
        if patch_path:
            return api("PATCH", patch_path.format(id=obj_id, slug=existing.get("slug")), json=payload)
        return existing
    return api("POST", create_path, json=payload)

def flow(slug):
    url = urljoin(base, f"flows/instances/{slug}/")
    for _ in range(60):
        response = requests.get(url, headers=headers, timeout=10)
        if response.status_code == 200:
            return response.json()["pk"]
        time.sleep(2)
    raise SystemExit(f"Required Authentik flow not found: {slug}")

def pk_list(values):
    pks = []
    for value in values or []:
        if isinstance(value, dict):
            pk = value.get("pk")
        else:
            pk = value
        if pk is not None and pk not in pks:
            pks.append(pk)
    return pks

def ensure_user_groups(username, group_pks):
    user = None
    for _ in range(60):
        user = find_one("core/users/", "username", username)
        if user:
            break
        time.sleep(2)
    if not user:
        raise SystemExit(f"Required Authentik user not found: {username}")

    current_groups = pk_list(user.get("groups"))
    updated_groups = current_groups[:]
    for group_pk in group_pks:
        if group_pk not in updated_groups:
            updated_groups.append(group_pk)

    if updated_groups != current_groups:
        user = api("PATCH", f"core/users/{user['pk']}/", json={"groups": updated_groups})
    return user

def required_scope_mapping_pks():
    required_scopes = ["openid", "profile", "email"]
    last_seen = {}
    for _ in range(90):
        mappings_by_scope = {}
        for mapping in list_all("propertymappings/provider/scope/"):
            scope = mapping.get("scope_name")
            if scope in required_scopes and scope not in mappings_by_scope:
                mappings_by_scope[scope] = mapping["pk"]
        if all(scope in mappings_by_scope for scope in required_scopes):
            return [mappings_by_scope[scope] for scope in required_scopes]
        last_seen = mappings_by_scope
        time.sleep(2)

    missing = [scope for scope in required_scopes if scope not in last_seen]
    raise SystemExit(
        "Required Authentik OIDC scope mappings did not become available: "
        + ", ".join(missing)
    )

wait_ready()

auth_flow = flow("default-authentication-flow")
authz_flow = flow("default-provider-authorization-implicit-consent")
# Use the full invalidation flow so RP-initiated logout also ends the authentik session.
invalidation_flow = flow("default-invalidation-flow")

scope_pks = required_scope_mapping_pks()

certificates = list_all("crypto/certificatekeypairs/")
signing_key = next(
    (cert["pk"] for cert in certificates if cert.get("name") == "authentik Self-signed Certificate"),
    certificates[0]["pk"] if certificates else None,
)
if not signing_key:
    raise SystemExit("Authentik signing certificate was not found")

app_public_url = os.environ["APP_PUBLIC_URL"].rstrip("/")
redirect_url = app_public_url + "/api/auth/callback"
post_logout_redirect_url = app_public_url + "/"
provider_logout_url = app_public_url + "/api/auth/frontchannel-logout"

oauth_provider = ensure_obj(
    "providers/oauth2/",
    "providers/oauth2/",
    "name",
    os.environ["OIDC_APP_NAME"],
    {
        "name": os.environ["OIDC_APP_NAME"],
        "authentication_flow": auth_flow,
        "authorization_flow": authz_flow,
        "invalidation_flow": invalidation_flow,
        "property_mappings": scope_pks,
        "client_type": "confidential",
        "grant_types": ["authorization_code", "refresh_token"],
        "client_id": os.environ["OIDC_CLIENT_ID"],
        "client_secret": os.environ["OIDC_CLIENT_SECRET"],
        "access_code_validity": "minutes=10",
        "access_token_validity": "hours=1",
        "refresh_token_validity": "days=30",
        "refresh_token_threshold": "days=3",
        "include_claims_in_id_token": True,
        "signing_key": signing_key,
        "encryption_key": None,
        "redirect_uris": [
            {"matching_mode": "strict", "url": redirect_url, "redirect_uri_type": "authorization"},
            {"matching_mode": "strict", "url": post_logout_redirect_url, "redirect_uri_type": "logout"},
        ],
        "logout_uri": provider_logout_url,
        "logout_method": "frontchannel",
        "sub_mode": "user_username",
        "issuer_mode": "per_provider",
    },
    patch_path="providers/oauth2/{id}/",
)

ensure_obj(
    "core/applications/",
    "core/applications/",
    "slug",
    "rag-system",
    {
        "name": os.environ["OIDC_APP_NAME"],
        "slug": "rag-system",
        "provider": oauth_provider["pk"],
        "meta_launch_url": os.environ["APP_PUBLIC_URL"],
        "open_in_new_tab": False,
    },
    patch_path="core/applications/{slug}/",
)

admin_group = ensure_obj(
    "core/groups/",
    "core/groups/",
    "name",
    os.environ["OIDC_ADMIN_GROUP"],
    {"name": os.environ["OIDC_ADMIN_GROUP"], "is_superuser": True},
)
user_group = ensure_obj(
    "core/groups/",
    "core/groups/",
    "name",
    os.environ["OIDC_USER_GROUP"],
    {"name": os.environ["OIDC_USER_GROUP"], "is_superuser": False},
)

bootstrap_admin = ensure_user_groups(
    os.environ.get("AUTHENTIK_BOOTSTRAP_USERNAME", "akadmin"),
    [admin_group["pk"], user_group["pk"]],
)

ldap_role = ensure_obj(
    "rbac/roles/",
    "rbac/roles/",
    "name",
    "RAG LDAP Search",
    {"name": "RAG LDAP Search"},
)

ldap_bind_group = ensure_obj(
    "core/groups/",
    "core/groups/",
    "name",
    "RAG LDAP Bind",
    {"name": "RAG LDAP Bind", "is_superuser": False, "roles": [ldap_role["pk"]]},
)

bind_user = find_one("core/users/", "username", os.environ["AUTHENTIK_LDAP_BIND_USERNAME"])
if not bind_user:
    bind_user = api("POST", "core/users/", json={
        "username": os.environ["AUTHENTIK_LDAP_BIND_USERNAME"],
        "name": "RAG LDAP Bind",
        "email": "ldap-bind@example.invalid",
        "is_active": True,
        "type": "service_account",
        "path": "services",
        "groups": [ldap_bind_group["pk"]],
    })
else:
    api("PATCH", f"core/users/{bind_user['pk']}/", json={"groups": [ldap_bind_group["pk"]]})
api("POST", f"core/users/{bind_user['pk']}/set_password/", json={"password": os.environ["AUTHENTIK_LDAP_BIND_PASSWORD"]})

ldap_provider = ensure_obj(
    "providers/ldap/",
    "providers/ldap/",
    "name",
    os.environ["AUTHENTIK_LDAP_PROVIDER_NAME"],
    {
        "name": os.environ["AUTHENTIK_LDAP_PROVIDER_NAME"],
        "authentication_flow": auth_flow,
        "authorization_flow": auth_flow,
        "invalidation_flow": invalidation_flow,
        "base_dn": os.environ["AUTHENTIK_LDAP_BASE_DN"],
        "uid_start_number": int(os.environ["AUTHENTIK_LDAP_UID_START"]),
        "gid_start_number": int(os.environ["AUTHENTIK_LDAP_GID_START"]),
        "search_mode": os.environ.get("AUTHENTIK_LDAP_SEARCH_MODE", "direct"),
        "bind_mode": os.environ.get("AUTHENTIK_LDAP_BIND_MODE", "direct"),
        "mfa_support": False,
    },
)

api("POST", f"rbac/permissions/assigned_by_roles/{ldap_role['pk']}/assign/", json={
    "permissions": ["authentik_providers_ldap.search_full_directory"],
})

ensure_obj(
    "core/applications/",
    "core/applications/",
    "slug",
    "rag-ldap",
    {
        "name": os.environ["AUTHENTIK_LDAP_APP_NAME"],
        "slug": "rag-ldap",
        "provider": ldap_provider["pk"],
        "meta_hide": True,
    },
    patch_path="core/applications/{slug}/",
)

service_connection = None
for _ in range(60):
    docker_connections = list_all("outposts/service_connections/docker/")
    if docker_connections:
        service_connection = docker_connections[0]["pk"]
        break
    time.sleep(2)
if not service_connection:
    raise SystemExit("Authentik Docker service connection was not discovered")
default_config = api("GET", "outposts/instances/default_settings/").get("config", {})
default_config.update({
    "authentik_host": "http://authentik-server:9000",
    "authentik_host_browser": os.environ["AUTHENTIK_PUBLIC_URL"],
    "authentik_host_insecure": True,
    "docker_network": "ragstack_default",
    "docker_map_ports": True,
    "container_image": os.environ["AUTHENTIK_OUTPOST_IMAGE"],
})

outpost_payload = {
    "name": os.environ["AUTHENTIK_LDAP_OUTPOST_NAME"],
    "type": "ldap",
    "providers": [ldap_provider["pk"]],
    "service_connection": service_connection,
    "config": default_config,
}
outpost = find_one("outposts/instances/", "name", os.environ["AUTHENTIK_LDAP_OUTPOST_NAME"])
if outpost:
    api("PATCH", f"outposts/instances/{outpost['pk']}/", json=outpost_payload)
else:
    api("POST", "outposts/instances/", json=outpost_payload)

print(json.dumps({
    "issuer": os.environ["AUTHENTIK_PUBLIC_URL"].rstrip("/") + "/application/o/rag-system/",
    "client_id": os.environ["OIDC_CLIENT_ID"],
    "client_secret": "<redacted>",
    "redirect_url": redirect_url,
    "admin_group": admin_group["name"],
    "user_group": user_group["name"],
    "bootstrap_admin": bootstrap_admin["username"],
    "ldap_bind_dn": f"cn={os.environ['AUTHENTIK_LDAP_BIND_USERNAME']},ou=users,{os.environ['AUTHENTIK_LDAP_BASE_DN']}",
}, indent=2))
PY
}

write_backend_env() {
  log "Writing Backend environment"
  # Auth cookies (session/CSRF/nonce) get the Secure attribute only on HTTPS.
  # Over plain HTTP browsers drop Secure cookies, which breaks the OIDC
  # round-trip with "Missing CSRF cookie". Derive the default from the public
  # URL scheme; respect an explicit override if the operator set one.
  : "${FS_COOKIE_SECURE:=$(case "$APP_PUBLIC_URL" in https://*) echo true ;; *) echo false ;; esac)}"
  {
    printf '# GENERATED by rag-container-install.sh -- 手編集禁止 (次回セットアップで上書きされる)\n'
    printf 'RAG_DATA_DIR=%s\n' "${RAG_CONTAINER_DATA_DIR@Q}"
    for setting_name in ${RAG_BACKEND_ENV_VARS:?}; do
      printf '%s=%s\n' "$setting_name" "${!setting_name@Q}"
    done
    cat <<EOF
AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR=/run/rag-system/native-backends/llama
GGML_BACKEND_STATE_DIR=/run/rag-system/native-backends/llama
WHISPER_CPP_BACKEND_STATE_DIR=/run/rag-system/native-backends/whisper
FS_OIDC_ISSUER_URL=${AUTHENTIK_PUBLIC_URL%/}/application/o/rag-system/
FS_OIDC_CLIENT_ID=${OIDC_CLIENT_ID@Q}
FS_OIDC_CLIENT_SECRET=${OIDC_CLIENT_SECRET@Q}
FS_OIDC_REDIRECT_URL=${APP_PUBLIC_URL%/}/api/auth/callback
EOF
  } >/etc/rag-system/backend.env
  chmod 0600 /etc/rag-system/backend.env
}

write_ai_env() {
  log "Writing AI Worker environment"
  {
    printf '# GENERATED by rag-container-install.sh -- 手編集禁止 (次回セットアップで上書きされる)\n'
    # glibc malloc アリーナを制限し、解放済みモデルメモリを OS へ返せるようにする
    printf 'MALLOC_ARENA_MAX=%s\n' "'2'"
    printf 'RAG_DATA_DIR=%s\n' "${RAG_CONTAINER_DATA_DIR@Q}"
    for setting_name in ${RAG_AI_ENV_VARS:?}; do
      printf '%s=%s\n' "$setting_name" "${!setting_name@Q}"
    done
  } >/etc/rag-system/ai-worker.env
  chmod 0600 /etc/rag-system/ai-worker.env
}

configure_sssd() {
  log "Configuring SSSD NSS-only LDAP lookup"
  local bind_dn wait_attempts
  log "Waiting for Authentik LDAP outpost on 127.0.0.1:389"
  # This job now overlaps Authentik provisioning, so keep enough slack for the outpost to appear.
  wait_attempts=$(( (SSSD_WAIT_TIMEOUT_SECONDS + 1) / 2 ))
  (( wait_attempts >= 1 )) || wait_attempts=1
  for _ in $(seq 1 "$wait_attempts"); do
    if timeout 2 bash -c '</dev/tcp/127.0.0.1/389' >/dev/null 2>&1; then
      break
    fi
    sleep 2
  done
  timeout 2 bash -c '</dev/tcp/127.0.0.1/389' >/dev/null 2>&1 || {
    docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' || true
    return 1
  }
  bind_dn="cn=${AUTHENTIK_LDAP_BIND_USERNAME},ou=users,${AUTHENTIK_LDAP_BASE_DN}"
  cat >/etc/sssd/sssd.conf <<EOF
[sssd]
domains = ${SSSD_DOMAIN}
config_file_version = 2
services = nss

[domain/${SSSD_DOMAIN}]
ldap_uri = ${SSSD_LDAP_URI}
ldap_search_base = ${AUTHENTIK_LDAP_BASE_DN}
ldap_default_bind_dn = ${bind_dn}
ldap_default_authtok_type = password
ldap_default_authtok = ${AUTHENTIK_LDAP_BIND_PASSWORD}
ldap_id_use_start_tls = false
ldap_tls_reqcert = never
ldap_user_search_base = ou=users,${AUTHENTIK_LDAP_BASE_DN}
ldap_schema = rfc2307bis
ldap_user_object_class = user
ldap_user_name = cn
ldap_user_uid_number = uidNumber
ldap_user_gid_number = gidNumber
ldap_user_home_directory = homeDirectory
default_shell = /usr/sbin/nologin
ldap_group_search_base = ou=groups,${AUTHENTIK_LDAP_BASE_DN}
ldap_group_object_class = group
ldap_group_name = cn
ldap_group_member = member
ldap_group_gid_number = gidNumber
ldap_id_mapping = False
use_fully_qualified_names = False
enumerate = False
cache_credentials = false
entry_cache_timeout = 0
entry_cache_user_timeout = 0
entry_cache_group_timeout = 0
entry_negative_timeout = 0
id_provider = ldap
auth_provider = none
chpass_provider = none

[nss]
filter_groups = root
filter_users = root
memcache_timeout = 0
reconnection_retries = 3
EOF
  chmod 0600 /etc/sssd/sssd.conf
  systemctl disable --now sssd-nss.socket >/dev/null 2>&1 || true
  systemctl enable --now sssd
  sss_cache -E >/dev/null 2>&1 || true
  systemctl restart sssd
  systemctl reset-failed sssd-nss.socket >/dev/null 2>&1 || true
}

configure_samba() {
  if [[ "${FS_SMB_ENABLED:-false}" != "true" ]]; then
    log "SMB share disabled (FS_SMB_ENABLED=${FS_SMB_ENABLED:-false})"
    systemctl disable --now smbd nmbd >/dev/null 2>&1 || true
    return 0
  fi
  log "Configuring Samba share [${FS_SMB_SHARE_NAME}] on ${FS_MOUNT_POINT}"
  mkdir -p "$FS_MOUNT_POINT"
  # SMB auth is NTLMv2 challenge-response, so smbd needs its own copy of each
  # password (tdbsam). The backend keeps that copy in sync with Authentik:
  # it runs smbpasswd whenever a user's plaintext password passes WebDAV
  # Basic auth or the settings-page "enable SMB" dialog. Unix identity
  # (uid/gid) resolves through SSSD, same as the rest of the system.
  cat >/etc/samba/smb.conf <<EOF
[global]
    server role = standalone server
    server string = ${FS_INSTANCE_NAME}
    server min protocol = SMB3
    smb encrypt = desired
    ntlm auth = ntlmv2-only
    smb ports = 445
    disable netbios = yes
    map to guest = Never
    restrict anonymous = 2
    passdb backend = tdbsam
    unix password sync = no
    obey pam restrictions = no
    load printers = no
    printing = bsd
    printcap name = /dev/null
    disable spoolss = yes
    # The share sits on the backend's FUSE mount, which the Web UI and AI
    # workers modify concurrently. Disable SMB client-side caching so their
    # writes stay visible to SMB clients immediately.
    kernel oplocks = no
    oplocks = no
    level2 oplocks = no
    smb2 leases = no

[${FS_SMB_SHARE_NAME}]
    path = ${FS_MOUNT_POINT}
    browseable = yes
    read only = no
EOF
  systemctl disable --now nmbd >/dev/null 2>&1 || true
  systemctl enable smbd >/dev/null 2>&1 || true
  systemctl restart smbd
}

build_backend() {
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    # AI ノードにバックエンドは無いが、whisper サービスは同じ cargo
    # ワークスペースの whisper_service バイナリなので、それだけを単体ビルドする。
    [[ "$INSTALL_AI_WHISPER" == "true" ]] || return 0
    log "Building whisper_service only (AI node)"
    install_rust
    # shellcheck disable=SC1091
    source "$HOME/.cargo/env"
    cd /opt/rag-system/apps/backend-rs
    cargo build --release --bin whisper_service
    return 0
  fi
  [[ "$INSTALL_BACKEND" == "true" ]] || return 0
  log "Building native Rust Backend"
  install_rust
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    log "Skipping production backend build in dev mode"
    return
  fi
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
  cd /opt/rag-system/apps/backend-rs
  cargo build --release --bins
}

build_frontend() {
  [[ "$INSTALL_FRONTEND" == "true" ]] || return 0
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    log "Skipping production frontend build in dev mode"
    return
  fi
  log "Building Frontend with native pnpm"
  install_frontend_toolchain
  mkdir -p /var/lib/rag-system/pnpm-store
  cd /opt/rag-system/apps/frontend-web
  pnpm config set store-dir /var/lib/rag-system/pnpm-store
  pnpm install --frozen-lockfile
  pnpm build
}

install_ai_worker() {
  # venv が必要なのは Python 系サービスのみ (whisper は Rust バイナリ)
  if [[ "$INSTALL_AI_YOMITOKU" != "true" && "$INSTALL_AI_FACE" != "true" && "$INSTALL_AI_CLIP" != "true" ]]; then
    log "Skipping AI Worker venv (no Python AI service enabled)"
    return 0
  fi
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    log "Skipping production AI Worker venv in dev mode"
    return
  fi
  log "Installing native AI Worker Python environment"
  cd /opt/rag-system/apps/ai-worker
  # Rebuild the venv from scratch when the requirements change: pip treats an
  # already-installed PyPI wheel (e.g. torchvision 0.28.0) as satisfying an
  # unpinned requirement, so an in-place install would keep a stale build
  # instead of pulling the +cu126 variant from the selected index.
  local req_hash marker
  req_hash="$(sha256sum \
    /opt/rag-system/apps/ai-worker/requirements.txt \
    /opt/rag-system/apps/ai-worker/install_worker_requirements.py \
    /opt/rag-system/apps/ai-worker/requirements.lock \
    /opt/rag-system/apps/ai-worker/requirements-torch-pypi.txt \
    /opt/rag-system/apps/ai-worker/requirements-torch-cpu.txt \
    /opt/rag-system/apps/ai-worker/requirements-torch-cu126.txt \
    | sha256sum | awk '{print $1}')"
  marker=/opt/rag-system/apps/ai-worker/.venv-requirements.sha256
  if [[ -x .venv/bin/python && "$req_hash" == "$(cat "$marker" 2>/dev/null || true)" ]]; then
    log "AI Worker venv is up to date; skipping reinstall"
    return
  fi
  rm -rf .venv
  python3 -m venv .venv
  .venv/bin/python -m pip install --upgrade pip wheel setuptools
  .venv/bin/python /opt/rag-system/apps/ai-worker/install_worker_requirements.py \
    --python .venv/bin/python \
    --requirements /opt/rag-system/apps/ai-worker/requirements.txt
  printf '%s\n' "$req_hash" >"$marker"
}

realesrgan_models_present() (
  local model_dir="$1"
  [[ -d "$model_dir" ]] || exit 1

  shopt -s nullglob
  local param_files=("$model_dir"/*.param)
  local bin_files=("$model_dir"/*.bin)
  [[ ${#param_files[@]} -gt 0 && ${#bin_files[@]} -gt 0 ]]
)

install_realesrgan_native() {
  [[ "$INSTALL_BACKEND" == "true" ]] || return 0

  local binary model_dir binary_dir archive tmpdir
  binary="${AI_IMAGE_UPSCALE_BINARY}"
  model_dir="${AI_IMAGE_UPSCALE_MODEL_DIR}"
  binary_dir="$(dirname "$binary")"
  if [[ -x "$binary" ]] && realesrgan_models_present "$model_dir"; then
    log "realesrgan-ncnn-vulkan already installed"
    return
  fi

  log "Installing realesrgan-ncnn-vulkan"
  mkdir -p "$binary_dir" "$model_dir"
  tmpdir="$(mktemp -d)"
  archive="$tmpdir/realesrgan-ncnn-vulkan.zip"
  curl -fsSL \
    "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-ubuntu.zip" \
    -o "$archive"
  python3 - "$archive" "$binary" "$model_dir" <<'PY'
import pathlib
import sys
import zipfile

archive = pathlib.Path(sys.argv[1])
binary = pathlib.Path(sys.argv[2])
model_dir = pathlib.Path(sys.argv[3])
binary.parent.mkdir(parents=True, exist_ok=True)
model_dir.mkdir(parents=True, exist_ok=True)

with zipfile.ZipFile(archive) as zf:
    for info in zf.infolist():
        if info.is_dir():
            continue
        name = pathlib.Path(info.filename).name
        if not name:
            continue
        data = zf.read(info)
        if name == "realesrgan-ncnn-vulkan":
            binary.write_bytes(data)
        elif name.endswith((".bin", ".param", ".md")):
            (model_dir / name).write_bytes(data)
PY
  chmod +x "$binary"
  [[ -x "$binary" ]] || die "realesrgan-ncnn-vulkan binary was not installed at $binary"
  rm -rf "$tmpdir"
}

clone_or_update_repo() {
  local repo_dir="$1"
  local repo_url="$2"

  if [[ -d "$repo_dir/.git" ]]; then
    git -C "$repo_dir" pull --ff-only
  else
    rm -rf "$repo_dir"
    git clone --depth 1 "$repo_url" "$repo_dir"
  fi
}

cuda_toolchain_available() {
  if command -v nvcc >/dev/null 2>&1; then
    return 0
  fi

  if [[ -n "${CUDAToolkit_ROOT:-}" && -x "${CUDAToolkit_ROOT%/}/bin/nvcc" ]]; then
    return 0
  fi

  local candidate
  for candidate in /usr/local/cuda/bin/nvcc /usr/local/cuda-*/bin/nvcc /opt/cuda/bin/nvcc; do
    [[ -x "$candidate" ]] && return 0
  done

  return 1
}

stage_native_source_tree() {
  local src_dir="$1"
  local dst_dir="$2"

  rm -rf "$dst_dir"
  python3 - "$src_dir" "$dst_dir" <<'PY'
import os
import shutil
import sys
from pathlib import Path

src = Path(sys.argv[1])
dst = Path(sys.argv[2])

if not src.exists():
    raise SystemExit(f"source tree not found: {src}")

def ignore(directory, names):
    ignored = {
        "build",
        "build-cuda-legacy",
        "build-legacy",
        "__pycache__",
    }
    if Path(directory) == src:
        ignored.add("models")
    return [name for name in names if name in ignored]

shutil.copytree(src, dst, symlinks=True, ignore=ignore)

build_info_src = src / "cmake/build-info.cmake"
build_info_dst = dst / "cmake/build-info.cmake"
build_info_dst.parent.mkdir(parents=True, exist_ok=True)
if build_info_src.exists():
    shutil.copy2(build_info_src, build_info_dst)
elif not build_info_dst.exists():
    build_info_dst.write_text(
        "set(BUILD_NUMBER 0)\n"
        "set(BUILD_COMMIT \"unknown\")\n"
        "set(BUILD_COMPILER \"unknown\")\n"
        "set(BUILD_TARGET \"unknown\")\n"
    )

models_src = src / "models"
models_dst = dst / "models"
if models_src.exists():
    if models_dst.exists() or models_dst.is_symlink():
        if models_dst.is_dir() and not models_dst.is_symlink():
            shutil.rmtree(models_dst)
        else:
            models_dst.unlink()
    os.symlink(models_src, models_dst)
PY
}

patch_native_backend_sources() {
  local repo_dir="$1"

  python3 - "$repo_dir" <<'PY'
from pathlib import Path
import sys

repo = Path(sys.argv[1])

cuda_path = repo / "ggml/src/ggml-cuda/ggml-cuda.cu"
backend_reg_path = repo / "ggml/src/ggml-backend-reg.cpp"

def patch_cuda(path: Path) -> None:
    text = path.read_text()
    marker = "GGML_BACKEND_DL_IMPL(ggml_backend_cuda_reg)"
    if "GGML_BACKEND_DL_SCORE_IMPL(ggml_backend_cuda_score_impl)" in text:
        return
    if marker not in text:
        raise SystemExit(f"marker not found in {path}")

    replacement = '''static int ggml_backend_cuda_score_impl() {
    int device_count = 0;
    cudaError_t err = cudaGetDeviceCount(&device_count);
    if (err != cudaSuccess || device_count <= 0) {
        return 0;
    }

#if defined(GGML_USE_HIP)
    return 1;
#else
    bool supported = false;
    for (int id = 0; id < device_count; ++id) {
        cudaDeviceProp prop;
        if (cudaGetDeviceProperties(&prop, id) != cudaSuccess) {
            continue;
        }

        const int cc = prop.major * 100 + prop.minor * 10;
#if defined(GGML_CUDA_VARIANT_LEGACY)
        if (cc >= 600 && cc < 800) {
            supported = true;
            break;
        }
#else
        if (cc >= 800) {
            supported = true;
            break;
        }
#endif
    }

    return supported ? 200 : 0;
#endif
}

GGML_BACKEND_DL_SCORE_IMPL(ggml_backend_cuda_score_impl)
GGML_BACKEND_DL_IMPL(ggml_backend_cuda_reg)'''
    path.write_text(text.replace(marker, replacement, 1))

def patch_backend_reg(path: Path) -> None:
    text = path.read_text()
    if "record_backend_state(" in text:
        return

    include_marker = "#include <filesystem>\n"
    if include_marker not in text:
        raise SystemExit(f"filesystem include marker not found in {path}")
    text = text.replace(include_marker, "#include <filesystem>\n#include <fstream>\n", 1)

    helper_marker = '''static std::string path_str(const fs::path & path) {
    try {
#if defined(__cpp_lib_char8_t)
        // C++20 and later: u8string() returns std::u8string
        const std::u8string u8str = path.u8string();
        return std::string(reinterpret_cast<const char *>(u8str.data()), u8str.size());
#else
        // C++17: u8string() returns std::string
        return path.u8string();
#endif
    } catch (...) {
        return std::string();
    }
}

struct ggml_backend_reg_entry {'''
    helper_replacement = '''static std::string path_str(const fs::path & path) {
    try {
#if defined(__cpp_lib_char8_t)
        // C++20 and later: u8string() returns std::u8string
        const std::u8string u8str = path.u8string();
        return std::string(reinterpret_cast<const char *>(u8str.data()), u8str.size());
#else
        // C++17: u8string() returns std::string
        return path.u8string();
#endif
    } catch (...) {
        return std::string();
    }
}

static void clear_backend_state(const char * backend_name) {
    const char * state_dir = std::getenv("GGML_BACKEND_STATE_DIR");
    if (state_dir == nullptr || state_dir[0] == '\\0') {
        return;
    }

    std::error_code ec;
    fs::path file = fs::u8path(state_dir) / (std::string(backend_name) + ".selected");
    fs::remove(file, ec);
}

static void record_backend_state(const char * backend_name, const fs::path & path) {
    const char * state_dir = std::getenv("GGML_BACKEND_STATE_DIR");
    if (state_dir == nullptr || state_dir[0] == '\\0') {
        return;
    }

    std::error_code ec;
    fs::path dir = fs::u8path(state_dir);
    fs::create_directories(dir, ec);
    if (ec) {
        GGML_LOG_DEBUG("%s: failed to create backend state dir %s: %s\\n", __func__, path_str(dir).c_str(), ec.message().c_str());
        return;
    }

    fs::path file = dir / (std::string(backend_name) + ".selected");
    std::ofstream out(file, std::ios::trunc);
    if (!out) {
        GGML_LOG_DEBUG("%s: failed to write backend state file %s\\n", __func__, path_str(file).c_str());
        return;
    }

    out << path_str(path) << '\\n';
}

struct ggml_backend_reg_entry {'''
    if helper_marker not in text:
        raise SystemExit(f"path_str helper marker not found in {path}")
    text = text.replace(helper_marker, helper_replacement, 1)

    load_marker = '''    int best_score = 0;
    fs::path best_path;
    std::error_code ec;'''
    load_replacement = '''    clear_backend_state(name);

    int best_score = 0;
    fs::path best_path;
    std::error_code ec;'''
    if load_marker not in text:
        raise SystemExit(f"load marker not found in {path}")
    text = text.replace(load_marker, load_replacement, 1)

    base_return = '                return get_reg().load_backend(path, silent);\n'
    if base_return not in text:
        raise SystemExit(f"base load return marker not found in {path}")
    text = text.replace(
        base_return,
        '''                auto reg = get_reg().load_backend(path, silent);
                if (reg) {
                    record_backend_state(name, path);
                }
                return reg;
''',
        1,
    )

    final_return = '    return get_reg().load_backend(best_path, silent);\n'
    if final_return not in text:
        raise SystemExit(f"final load return marker not found in {path}")
    text = text.replace(
        final_return,
        '''    auto reg = get_reg().load_backend(best_path, silent);
    if (reg) {
        record_backend_state(name, best_path);
    }
    return reg;
''',
        1,
    )

    path.write_text(text)

patch_cuda(cuda_path)
patch_backend_reg(backend_reg_path)
PY
}

build_legacy_cuda_backend() {
  local repo_dir="$1"
  local legacy_build_dir="$2"
  local legacy_module="$3"

  [[ -f "$repo_dir/build/bin/libggml-cuda.so" ]] || return 0

  log "Building legacy CUDA backend variant"
  rm -rf "$legacy_build_dir"
  if ! cmake -S "$repo_dir" -B "$legacy_build_dir" \
      -DGGML_BACKEND_DL=ON \
      -DBUILD_SHARED_LIBS=ON \
      -DGGML_NATIVE=OFF \
      -DGGML_CPU_ALL_VARIANTS=ON \
      -DGGML_CUDA=ON \
      -DGGML_VULKAN=OFF \
      -DGGML_HIP=OFF \
      -DCMAKE_CUDA_FLAGS=-DGGML_CUDA_VARIANT_LEGACY; then
    log "Skipping legacy CUDA backend build for ${repo_dir}"
    rm -rf "$legacy_build_dir"
    return 0
  fi

  if ! cmake --build "$legacy_build_dir" --config Release --target ggml-cuda -j"$(nproc)"; then
    log "Skipping legacy CUDA backend build for ${repo_dir}"
    rm -rf "$legacy_build_dir"
    return 0
  fi

  if [[ -f "$legacy_build_dir/bin/libggml-cuda.so" ]]; then
    cp -f "$legacy_build_dir/bin/libggml-cuda.so" "$legacy_module"
  fi
  rm -rf "$legacy_build_dir"
}

install_native_llama_cpp() {
  log "Skipping llama.cpp build; prebuilt binaries are used"
  return 0
}

install_native_whisper_cpp() {
  log "Skipping whisper.cpp build; prebuilt binaries are used"
  return 0
}

install_native_ai_stack() {
  log "Skipping native AI stack build; prebuilt binaries are used"
  return 0
}

install_ollama() {
  [[ "$INSTALL_OLLAMA" == "true" ]] || return 0
  log "Installing native Ollama"
  if [[ -n "$OLLAMA_VERSION" ]]; then
    curl -fsSL https://ollama.com/install.sh | OLLAMA_VERSION="$OLLAMA_VERSION" sh
  else
    curl -fsSL https://ollama.com/install.sh | sh
  fi

  local ollama_bin
  ollama_bin="$(command -v ollama || true)"
  [[ -n "$ollama_bin" ]] || ollama_bin="/usr/local/bin/ollama"
  [[ -x "$ollama_bin" ]] || die "ollama binary was not installed"
  id ollama >/dev/null 2>&1 || die "ollama user was not created"

  install -d -o ollama -g ollama -m 0755 "$OLLAMA_MODELS"

  mkdir -p /etc/systemd/system/ollama.service.d
  local ollama_service_host
  ollama_service_host="${OLLAMA_HOST#http://}"
  ollama_service_host="${ollama_service_host#https://}"
  cat >/etc/systemd/system/ollama.service.d/override.conf <<EOF
[Service]
Environment="OLLAMA_HOST=${ollama_service_host}"
Environment="OLLAMA_MODELS=${OLLAMA_MODELS}"
Environment="OLLAMA_NO_CLOUD=${OLLAMA_NO_CLOUD}"
EOF

  systemctl daemon-reload
  systemctl enable ollama >/dev/null 2>&1 || true
  systemctl restart ollama

  log "Waiting for Ollama API"
  local ollama_port ollama_url
  ollama_port="${OLLAMA_HOST##*:}"
  ollama_url="http://127.0.0.1:${ollama_port}"
  for _ in $(seq 1 60); do
    if curl -fsS "$ollama_url/api/tags" >/dev/null 2>&1; then
      break
    fi
    sleep 2
  done
  curl -fsS "$ollama_url/api/tags" >/dev/null 2>&1 || die "Ollama API did not become ready"

  log "Ollama is ready; models will be downloaded lazily by the AI worker"
}

# AI ノード (RAG_NODE_ROLE=ai) には Docker サポートサービス/認証基盤/SSSD が無い。
support_services_async_job() {
  [[ "${RAG_NODE_ROLE:-full}" == "ai" ]] && { log "Skipping support services (AI node)"; return 0; }
  start_support_services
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

ASYNC_LOG_DIR=""
ASYNC_TMUX_SESSION=""
ASYNC_JOB_NAMES=()
ASYNC_JOB_PIDS=()
ASYNC_JOB_PANES=()
ASYNC_VIEWER_PIDS=()

async_prepare_logs() {
  ASYNC_LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/rag-system-setup-$(date +'%Y%m%d-%H%M%S').XXXXXX")"
  ASYNC_JOB_NAMES=()
  ASYNC_JOB_PIDS=()
  ASYNC_JOB_PANES=()
  ASYNC_VIEWER_PIDS=()
  ASYNC_TMUX_SESSION=""
  ln -sfn "$ASYNC_LOG_DIR" "${TMPDIR:-/tmp}/rag-system-setup-current"
  : >"$ASYNC_LOG_DIR/status.log"
  log "Parallel setup logs: $ASYNC_LOG_DIR"
}

async_job_log() {
  printf '%s/%s.log\n' "$ASYNC_LOG_DIR" "$1"
}

run_async_job() {
  local name="$1"
  shift
  local logfile statusfile pid
  logfile="$(async_job_log "$name")"
  statusfile="$ASYNC_LOG_DIR/${name}.status"
  ASYNC_JOB_NAMES+=("$name")

  (
    set -Eeuo pipefail
    ASYNC_JOB_NAME="$name"
    ASYNC_LOG_FILE="$logfile"
    ASYNC_STATUS_FILE="$statusfile"

    async_job_exit() {
      local rc="$?"
      local ended_ns elapsed_ns ended state
      ended_ns="$(now_ns)"
      elapsed_ns=$((ended_ns - ASYNC_JOB_STARTED_NS))
      ended="$(date +'%Y-%m-%dT%H:%M:%S%z')"
      if (( rc == 0 )); then
        state="completed"
      else
        state="failed"
      fi
      printf '\n[%s] job %s %s in %s (rc=%s)\n' "$ended" "$ASYNC_JOB_NAME" "$state" "$(format_duration_ns "$elapsed_ns")" "$rc"
      printf '%s\t%s\t%s\t%s\n' "$rc" "$ASYNC_JOB_STARTED_NS" "$ended_ns" "$elapsed_ns" >"$ASYNC_STATUS_FILE"
      printf '%s %s rc=%s duration=%s log=%s\n' "$ended" "$ASYNC_JOB_NAME" "$rc" "$(format_duration_ns "$elapsed_ns")" "$ASYNC_LOG_FILE" >>"$ASYNC_LOG_DIR/status.log"
    }
    trap async_job_exit EXIT

    ASYNC_JOB_STARTED_NS="$(now_ns)"
    printf '[%s] job %s started\n' "$(date +'%Y-%m-%dT%H:%M:%S%z')" "$ASYNC_JOB_NAME"
    "$@"
  ) >"$logfile" 2>&1 &
  pid="$!"
  ASYNC_JOB_PIDS+=("$pid")
  log "Started $name job (pid $pid, log $logfile)"
}

wait_for_async_status_files() {
  local name pending
  while :; do
    pending=0
    for name in "${ASYNC_JOB_NAMES[@]}"; do
      if [[ ! -f "$ASYNC_LOG_DIR/${name}.status" ]]; then
        pending=1
        break
      fi
    done
    (( pending == 0 )) && return 0
    sleep 1
  done
}

write_tmux_tail_script() {
  cat >"$ASYNC_LOG_DIR/tail-pane.sh" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail
name="$1"
logfile="$2"
printf '\033]2;%s\033\\' "$name" 2>/dev/null || true
printf '[%s] %s\n' "$name" "$logfile"
while [[ ! -f "$logfile" ]]; do
  sleep 0.2
done
exec tail -n +1 -F "$logfile"
EOF
  chmod +x "$ASYNC_LOG_DIR/tail-pane.sh"
}

tmux_tail_command() {
  local name="$1"
  local cmd
  printf -v cmd '%q %q %q' "$ASYNC_LOG_DIR/tail-pane.sh" "$name" "$(async_job_log "$name")"
  printf '%s\n' "$cmd"
}

start_tmux_dashboard() {
  [[ "${ASYNC_SETUP_TMUX:-auto}" != "false" ]] || return 1
  [[ -t 1 ]] || return 1
  [[ -z "${TMUX:-}" || "${ASYNC_SETUP_TMUX:-auto}" == "force" ]] || return 1
  command -v tmux >/dev/null 2>&1 || return 1

  local index name cmd first pane_id
  ASYNC_TMUX_SESSION="rag-setup-$$"
  ASYNC_JOB_PANES=()
  write_tmux_tail_script
  tmux kill-session -t "$ASYNC_TMUX_SESSION" >/dev/null 2>&1 || true

  first=true
  for index in "${!ASYNC_JOB_NAMES[@]}"; do
    name="${ASYNC_JOB_NAMES[$index]}"
    cmd="$(tmux_tail_command "$name")"
    if [[ "$first" == "true" ]]; then
      pane_id="$(tmux new-session -d -P -F '#{pane_id}' -s "$ASYNC_TMUX_SESSION" -n "$name" "$cmd")" || return 1
      first=false
    else
      pane_id="$(tmux split-window -d -P -F '#{pane_id}' -t "${ASYNC_TMUX_SESSION}:0" "$cmd")" || return 1
      tmux select-layout -t "${ASYNC_TMUX_SESSION}:0" tiled >/dev/null || true
    fi
    ASYNC_JOB_PANES+=("$pane_id")
  done

  tmux set-option -t "$ASYNC_TMUX_SESSION" status-left ' rag async ' >/dev/null || true
  tmux set-option -t "$ASYNC_TMUX_SESSION" status-right ' %H:%M ' >/dev/null || true
  (
    declare -A seen_panes=()
    all_done=0
    index=""
    name=""
    pane=""
    statusfile=""
    while :; do
      all_done=1
      for index in "${!ASYNC_JOB_NAMES[@]}"; do
        name="${ASYNC_JOB_NAMES[$index]}"
        pane="${ASYNC_JOB_PANES[$index]}"
        statusfile="$ASYNC_LOG_DIR/${name}.status"
        if [[ -z "${seen_panes[$index]:-}" && -f "$statusfile" ]]; then
          tmux kill-pane -t "$pane" >/dev/null 2>&1 || true
          tmux select-layout -t "${ASYNC_TMUX_SESSION}:0" tiled >/dev/null 2>&1 || true
          seen_panes["$index"]=1
        fi
        if [[ -z "${seen_panes[$index]:-}" ]]; then
          all_done=0
        fi
      done
      (( all_done == 0 )) || break
      sleep 1
    done
    sleep 3
    tmux kill-session -t "$ASYNC_TMUX_SESSION" >/dev/null 2>&1 || true
  ) &

  log "Attaching tmux dashboard. Detach with Ctrl-b d to keep setup running in this console."
  tmux attach-session -t "$ASYNC_TMUX_SESSION" || true
  return 0
}

start_prefixed_log_viewer() {
  local name logfile viewer_pid index color reset
  local -a colors=(
    $'\033[38;5;39m'
    $'\033[38;5;208m'
    $'\033[38;5;45m'
    $'\033[38;5;213m'
    $'\033[38;5;82m'
    $'\033[38;5;220m'
  )
  reset=$'\033[0m'
  ASYNC_VIEWER_PIDS=()
  log "Streaming parallel logs with prefixes"
  for index in "${!ASYNC_JOB_NAMES[@]}"; do
    name="${ASYNC_JOB_NAMES[$index]}"
    logfile="$(async_job_log "$name")"
    color="${colors[$((index % ${#colors[@]}))]}"
    (
      viewer_pid="$BASHPID"
      while [[ ! -f "$logfile" ]]; do
        sleep 0.2
      done
      tail --pid="$viewer_pid" -n +1 -F "$logfile" 2>/dev/null | awk -v prefix="$name" -v color="$color" -v reset="$reset" '{printf "%s[%s]%s %s\n", color, prefix, reset, $0; fflush();}'
    ) &
    ASYNC_VIEWER_PIDS+=("$!")
  done
}

stop_prefixed_log_viewer() {
  if (( ${#ASYNC_VIEWER_PIDS[@]} == 0 )); then
    return 0
  fi
  kill "${ASYNC_VIEWER_PIDS[@]}" >/dev/null 2>&1 || true
  wait "${ASYNC_VIEWER_PIDS[@]}" >/dev/null 2>&1 || true
  ASYNC_VIEWER_PIDS=()
}

cleanup_async_view() {
  stop_prefixed_log_viewer
  if [[ -n "$ASYNC_TMUX_SESSION" ]] && command -v tmux >/dev/null 2>&1; then
    tmux kill-session -t "$ASYNC_TMUX_SESSION" >/dev/null 2>&1 || true
    ASYNC_TMUX_SESSION=""
  fi
}

abort_async_jobs() {
  local pid
  cleanup_async_view
  for pid in "${ASYNC_JOB_PIDS[@]}"; do
    kill "$pid" >/dev/null 2>&1 || true
  done
}

wait_async_jobs() {
  local index name pid logfile statusfile rc failed elapsed_ns
  failed=0
  for index in "${!ASYNC_JOB_PIDS[@]}"; do
    name="${ASYNC_JOB_NAMES[$index]}"
    pid="${ASYNC_JOB_PIDS[$index]}"
    logfile="$(async_job_log "$name")"
    statusfile="$ASYNC_LOG_DIR/${name}.status"
    elapsed_ns=""
    if wait "$pid"; then
      if [[ -f "$statusfile" ]]; then
        IFS=$'\t' read -r _ _ _ elapsed_ns <"$statusfile" || true
      fi
      if [[ -n "${elapsed_ns:-}" ]]; then
        log "$name job completed in $(format_duration_ns "$elapsed_ns")"
      else
        log "$name job completed"
      fi
    else
      rc="$?"
      failed=1
      if [[ -f "$statusfile" ]]; then
        IFS=$'\t' read -r _ _ _ elapsed_ns <"$statusfile" || true
      fi
      if [[ -n "${elapsed_ns:-}" ]]; then
        log "$name job failed after $(format_duration_ns "$elapsed_ns") with exit code $rc. Last 80 log lines:"
      else
        log "$name job failed with exit code $rc. Last 80 log lines:"
      fi
      tail -n 80 "$logfile" >&2 || true
      abort_async_jobs
      break
    fi
  done

  if (( failed != 0 )); then
    log "Parallel setup failed. Full logs are in $ASYNC_LOG_DIR"
    return 1
  fi

  log "Parallel setup jobs completed"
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
    native-ai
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
  run_async_job native-ai install_native_ai_stack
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

# ホスト側 ai_gateway_services() の複製 (コンテナ内スクリプトは別ファイルになるため)。
ai_gateway_services() {
  local worker_host="${AI_WORKER_HOST:-127.0.0.1}" ollama_hostport
  [[ "$worker_host" == "0.0.0.0" || -z "$worker_host" ]] && worker_host="127.0.0.1"
  ollama_hostport="${OLLAMA_HOST:-127.0.0.1:11434}"
  ollama_hostport="${ollama_hostport#http://}"
  ollama_hostport="${ollama_hostport#https://}"
  [[ "$ollama_hostport" == 0.0.0.0:* ]] && ollama_hostport="127.0.0.1:${ollama_hostport#0.0.0.0:}"
  [[ "${INSTALL_OLLAMA:-true}" == "true" ]] && printf 'ollama %s\n' "$ollama_hostport"
  [[ "${INSTALL_AI_YOMITOKU:-true}" == "true" ]] && printf 'yomitoku %s:8601\n' "$worker_host"
  [[ "${INSTALL_AI_FACE:-true}" == "true" ]] && printf 'face %s:8602\n' "$worker_host"
  [[ "${INSTALL_AI_CLIP:-true}" == "true" ]] && printf 'clip %s:8603\n' "$worker_host"
  [[ "${INSTALL_AI_WHISPER:-true}" == "true" ]] && printf 'whisper 127.0.0.1:8604\n'
  return 0
}

# AI ゲートウェイの Caddy サイトブロック。1 ポートで /<service>/* を各サービスへ
# 振り分け、X-Internal-Token をゲートウェイで検証する (サービス側の検証は二重防御)。
# - `route` で書いているのは評価順を固定するため: `handle` はパスの長さで並び替え
#   られるので、トークン検査より先にパスが一致してしまう。
# - `header_up Host`: Ollama はループバック待受時に Host を検査し、Tailscale の
#   100.x は private 扱いにならず 403 になる。上流アドレスに揃えて回避する。
# - `flush_interval -1`: Ollama の NDJSON ストリーミングを即時フラッシュ。
# - `response_header_timeout 30m`: モデルロード込みの推論は分単位で待つ。
ai_gateway_caddy_block() {
  local service upstream routes=""
  while read -r service upstream; do
    [[ -n "$service" ]] || continue
    routes+="$(cat <<EOF

        # /${service}/api/... -> http://${upstream}/api/...
        handle_path /${service}/* {
            reverse_proxy ${upstream} {
                header_up Host {upstream_hostport}
                flush_interval -1
                transport http {
                    response_header_timeout 30m
                }
            }
        }
EOF
)"
  done < <(ai_gateway_services)
  cat <<EOF

# --- AI gateway: 1 ポート公開、パスでサービス振り分け、共有トークン必須 ---
http://:${AI_GATEWAY_PORT} {
    route {
        @healthz path /healthz
        respond @healthz "ok" 200

        @unauthorized not header X-Internal-Token "${FS_INTERNAL_API_TOKEN}"
        respond @unauthorized "invalid X-Internal-Token" 403
${routes}

        respond "unknown AI service" 404
    }
}
EOF
}

write_caddyfile() {
  local gateway_block=""
  if [[ "${AI_GATEWAY_ENABLED:-false}" == "true" ]]; then
    gateway_block="$(ai_gateway_caddy_block)"
  fi
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    log "Writing Caddy AI gateway (AI node: no app/auth sites)"
    printf '%s\n' "$gateway_block" >/etc/caddy/Caddyfile
    systemctl enable --now caddy
    systemctl reload caddy || systemctl restart caddy
    return 0
  fi
  log "Writing Caddy reverse proxy"
  local app_hostport app_scheme auth_hostport auth_scheme frontend_handle
  app_hostport="$(url_hostport "$APP_PUBLIC_URL")"
  app_scheme="$(url_scheme "$APP_PUBLIC_URL")"
  auth_hostport="$(url_hostport "$AUTHENTIK_PUBLIC_URL")"
  auth_scheme="$(url_scheme "$AUTHENTIK_PUBLIC_URL")"
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    frontend_handle="$(cat <<EOF
    handle {
        reverse_proxy 127.0.0.1:${DEV_FRONTEND_PORT}
    }
EOF
)"
  else
    frontend_handle="$(cat <<EOF
    handle /share* {
        reverse_proxy 127.0.0.1:${FS_API_PORT} {
            header_up X-Forwarded-Proto ${app_scheme}
            header_up X-Forwarded-Host ${app_hostport}
        }
    }

    handle {
        root * /opt/rag-system/apps/frontend-web/dist
        try_files {path} /index.html
        file_server
    }
EOF
)"
  fi
  # Browser-side hardening headers. HSTS only makes sense when the public URL
  # is https (Caddy here terminates plain HTTP behind whatever fronts it).
  local security_headers
  security_headers='        X-Content-Type-Options nosniff
        Referrer-Policy strict-origin-when-cross-origin
        X-Frame-Options SAMEORIGIN
        Permissions-Policy "camera=(), microphone=(), geolocation=()"'
  if [[ "$app_scheme" == "https" ]]; then
    security_headers+='
        Strict-Transport-Security "max-age=31536000; includeSubDomains"'
  fi
  cat >/etc/caddy/Caddyfile <<EOF
http://:${APP_SERVICE_PORT} {
    # Caddy's encoder buffers streaming responses before it has enough data to
    # emit a compressed block. EventSource requests advertise
    # Accept: text/event-stream, so keep them out of the encode handler while
    # retaining compression for regular API and frontend responses.
    @not_sse not header Accept *text/event-stream*
    encode @not_sse gzip zstd

    # Applied to every response, including proxied ones (published pages and
    # Collabora carry their own CSP; these headers only add, never override
    # a frame-ancestors policy the backend already set).
    header {
${security_headers}
        defer
    }

    handle /api/v1/internal* {
        respond 404
    }

    handle /api/ai* {
        respond 404
    }

    handle /api/fs* {
        uri replace /api/fs /api/v1/internal
        reverse_proxy 127.0.0.1:${FS_API_PORT} {
            header_up X-Forwarded-Proto ${app_scheme}
            header_up X-Forwarded-Host ${app_hostport}
        }
    }

    handle /api/auth* {
        reverse_proxy 127.0.0.1:${FS_API_PORT} {
            header_up X-Forwarded-Proto ${app_scheme}
            header_up X-Forwarded-Host ${app_hostport}
        }
    }

    handle /api/setup* {
        reverse_proxy 127.0.0.1:${FS_API_PORT} {
            header_up X-Forwarded-Proto ${app_scheme}
            header_up X-Forwarded-Host ${app_hostport}
        }
    }

    handle /api/v1/public* {
        reverse_proxy 127.0.0.1:${FS_API_PORT} {
            header_up X-Forwarded-Proto ${app_scheme}
            header_up X-Forwarded-Host ${app_hostport}
        }
    }

    handle /api/wopi* {
        reverse_proxy 127.0.0.1:${FS_API_PORT} {
            header_up X-Forwarded-Proto ${app_scheme}
            header_up X-Forwarded-Host ${app_hostport}
        }
    }

    handle /dav* {
        reverse_proxy 127.0.0.1:${FS_API_PORT} {
            header_up X-Forwarded-Proto ${app_scheme}
            header_up X-Forwarded-Host ${app_hostport}
        }
    }

    handle /pages* {
        reverse_proxy 127.0.0.1:${FS_API_PORT} {
            header_up X-Forwarded-Proto ${app_scheme}
            header_up X-Forwarded-Host ${app_hostport}
        }
    }

    # Office (Collabora): cool.html goes through the backend so WOPISrc and
    # data-host get rewritten for whatever host/scheme the browser is using.
    # Everything else is proxied straight to Collabora (plain HTTP on
    # loopback; no dedicated public port). Caddy's default X-Forwarded-*
    # handling forwards the real request host.
    # Cookies are stripped everywhere: Collabora never uses them (WOPI auth
    # travels in access_token) and oversized cookies (e.g. Authentik sessions,
    # shared per-host across ports) exceed coolwsd's header size limit, which
    # makes it hang without replying.
    handle /browser/dist/cool.html* {
        reverse_proxy 127.0.0.1:${FS_API_PORT}
    }

    handle /browser* {
        reverse_proxy http://127.0.0.1:9980 {
            header_up -Cookie
        }
    }

    handle /hosting* {
        reverse_proxy http://127.0.0.1:9980 {
            header_up -Cookie
        }
    }

    handle /cool* {
        reverse_proxy http://127.0.0.1:9980 {
            # coolwsd (ssl.termination=true) validates the websocket Origin
            # against https://<Host>; normalize it so any public scheme/host
            # works. Document access is still gated by the WOPI token.
            header_up Origin "https://{http.request.hostport}"
            header_up -Cookie
        }
    }

${frontend_handle}
}

http://:${AUTHENTIK_SERVICE_PORT} {
    reverse_proxy 127.0.0.1:9000 {
        header_up Host ${auth_hostport}
        header_up X-Forwarded-Proto ${auth_scheme}
        header_up X-Forwarded-Host ${auth_hostport}
    }
}
${gateway_block}
EOF
  systemctl enable --now caddy
  systemctl reload caddy || systemctl restart caddy
}

write_systemd_services() {
  log "Writing systemd services"
  local rag_ai_after rag_ai_wants backend_exec ai_workdir ai_exec
  local rag_index_after rag_index_wants rag_index_workdir rag_index_exec
  local llama_embedding_exec
  rag_ai_after="rag-backend.service docker.service network-online.target"
  rag_ai_wants="network-online.target"
  rag_index_after="rag-backend.service rag-llama-embedding.service docker.service network-online.target"
  rag_index_wants="rag-backend.service rag-llama-embedding.service network-online.target"
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    # AI ノードにはバックエンドも Docker も無い
    rag_ai_after="network-online.target"
  fi
  if [[ "$INSTALL_OLLAMA" == "true" ]]; then
    rag_ai_after="ollama.service ${rag_ai_after}"
    rag_ai_wants="ollama.service ${rag_ai_wants}"
  fi
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    backend_exec="/var/lib/rag-system/dev/backend-target/release/fs"
    ai_workdir="/var/lib/rag-system/dev/ai-worker-runtime"
    ai_exec="/var/lib/rag-system/dev/ai-worker-venv/bin/python /opt/rag-system/apps/ai-worker/main.py"
    rag_index_workdir="/opt/rag-system/apps/backend-rs"
    rag_index_exec="/var/lib/rag-system/dev/backend-target/release/rag_index_worker"
    whisper_service_exec="/var/lib/rag-system/dev/backend-target/release/whisper_service"
  else
    backend_exec="/opt/rag-system/apps/backend-rs/target/release/fs"
    ai_workdir="/opt/rag-system/apps/ai-worker"
    ai_exec="/opt/rag-system/apps/ai-worker/.venv/bin/python /opt/rag-system/apps/ai-worker/main.py"
    rag_index_workdir="/opt/rag-system/apps/backend-rs"
    rag_index_exec="/opt/rag-system/apps/backend-rs/target/release/rag_index_worker"
    whisper_service_exec="/opt/rag-system/apps/backend-rs/target/release/whisper_service"
  fi
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    llama_embedding_exec="/var/lib/rag-system/dev/backend-target/release/llama-native-launcher"
  else
    llama_embedding_exec="/opt/rag-system/apps/backend-rs/target/release/llama-native-launcher"
  fi
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    # AI ノード: バックエンド系ユニットは書かない (残骸があれば止める)
    systemctl disable --now rag-llama-embedding rag-backend rag-index-worker >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/rag-llama-embedding.service \
      /etc/systemd/system/rag-backend.service \
      /etc/systemd/system/rag-index-worker.service
  else
  cat >/etc/systemd/system/rag-llama-embedding.service <<EOF
[Unit]
Description=RAG System llama.cpp Embedding Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/rag-system/apps/backend-rs
EnvironmentFile=/etc/rag-system/backend.env
ExecStart=${llama_embedding_exec} --host ${LLAMA_CPP_EMBEDDING_SERVER_HOST} --port ${LLAMA_CPP_EMBEDDING_SERVER_PORT} --embedding --pooling cls --no-ui --parallel 1 -m ${AI_EMBEDDING_NATIVE_MODEL} -c ${AI_EMBEDDING_NATIVE_CONTEXT} -b ${AI_EMBEDDING_NATIVE_BATCH} -ub ${AI_EMBEDDING_NATIVE_UBATCH} -t ${AI_EMBEDDING_NATIVE_THREADS} --threads-batch ${AI_EMBEDDING_NATIVE_THREADS} -ngl ${AI_EMBEDDING_NATIVE_GPU_LAYERS}
ExecStartPost=/bin/sh -lc 'i=0; while [ \$i -lt 300 ]; do if curl -fsS http://127.0.0.1:${LLAMA_CPP_EMBEDDING_SERVER_PORT}/v1/models >/dev/null; then exit 0; fi; i=\$((i + 1)); sleep 1; done; echo "llama embedding server did not become ready" >&2; exit 1'
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

  cat >/etc/systemd/system/rag-backend.service <<EOF
[Unit]
Description=RAG System Backend
After=rag-llama-embedding.service docker.service network-online.target sssd.service
Wants=rag-llama-embedding.service network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/rag-system/apps/backend-rs
EnvironmentFile=/etc/rag-system/backend.env
ExecStartPre=/bin/sh -lc 'mkdir -p "$FS_MOUNT_POINT"; fusermount3 -uz "$FS_MOUNT_POINT" 2>/dev/null || umount -l "$FS_MOUNT_POINT" 2>/dev/null || true'
ExecStart=${backend_exec}
ExecStopPost=/bin/sh -lc 'fusermount3 -uz "$FS_MOUNT_POINT" 2>/dev/null || umount -l "$FS_MOUNT_POINT" 2>/dev/null || true'
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

  cat >/etc/systemd/system/rag-index-worker.service <<EOF
[Unit]
Description=RAG System Index Worker
After=${rag_index_after}
Wants=${rag_index_wants}

[Service]
Type=simple
WorkingDirectory=${rag_index_workdir}
EnvironmentFile=/etc/rag-system/backend.env
ExecStart=${rag_index_exec}
Restart=always
RestartSec=5
# Hardening: the worker only talks HTTP to the backend / AI services and
# writes under RAG_DATA_DIR and /run (native backend state).
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ReadWritePaths=-${RAG_CONTAINER_DATA_DIR} -/run/rag-system

[Install]
WantedBy=multi-user.target
EOF
  fi

  rm -f /etc/systemd/system/rag-ai-worker.service
  local ai_service ai_port
  for ai_service in yomitoku:8601 face:8602 clip:8603; do
    ai_port="${ai_service#*:}"
    ai_service="${ai_service%%:*}"
    cat >"/etc/systemd/system/rag-${ai_service}.service" <<EOF
[Unit]
Description=RAG System AI service (${ai_service})
After=${rag_ai_after}
Wants=${rag_ai_wants}

[Service]
Type=simple
WorkingDirectory=${ai_workdir}
EnvironmentFile=/etc/rag-system/ai-worker.env
Environment=AI_WORKER_MODE=${ai_service}
Environment=AI_WORKER_SERVICE_PORT=${ai_port}
ExecStart=${ai_exec}
Restart=always
RestartSec=5
# Hardening: model caches live under the service user's HOME (~/.cache,
# ~/.insightface), so HOME stays writable; the rest of the system does not.
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ReadWritePaths=-${RAG_CONTAINER_DATA_DIR}

[Install]
WantedBy=multi-user.target
EOF
  done

  cat >/etc/systemd/system/rag-whisper.service <<EOF
[Unit]
Description=RAG System AI service (whisper)
After=rag-backend.service network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${rag_index_workdir}
EnvironmentFile=/etc/rag-system/backend.env
Environment=WHISPER_SERVICE_PORT=8604
ExecStart=${whisper_service_exec}
Restart=always
RestartSec=5
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ReadWritePaths=-${RAG_CONTAINER_DATA_DIR} -/run/rag-system

[Install]
WantedBy=multi-user.target
EOF

  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    cat >/etc/systemd/system/rag-frontend-dev.service <<EOF
[Unit]
Description=RAG System Frontend Vite Dev Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/rag-system/apps/frontend-web
Environment=CHOKIDAR_USEPOLLING=true
Environment=INTERNAL_COLLABORA_URL=${APP_PUBLIC_URL%/}
Environment=PNPM_HOME=/var/lib/rag-system/dev/pnpm-home
Environment=XDG_CACHE_HOME=/var/lib/rag-system/dev/frontend-cache
ExecStartPre=/bin/sh -lc 'if [ -L /opt/rag-system/apps/frontend-web/node_modules ] || [ -f /opt/rag-system/apps/frontend-web/node_modules ]; then rm -f /opt/rag-system/apps/frontend-web/node_modules; fi; mkdir -p /opt/rag-system/apps/frontend-web/node_modules /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home /var/lib/rag-system/dev/frontend-cache'
ExecStartPre=/bin/sh -lc 'cd /opt/rag-system/apps/frontend-web && pnpm config set store-dir /var/lib/rag-system/dev/pnpm-store && lock_hash="\$(sha256sum package.json pnpm-lock.yaml .npmrc 2>/dev/null | sha256sum | cut -d" " -f1)" && marker=/var/lib/rag-system/dev/frontend-pnpm-lock.sha256 && if [ ! -x node_modules/.bin/vite ] || [ "\$(cat "\$marker" 2>/dev/null)" != "\$lock_hash" ]; then CI=true pnpm install --frozen-lockfile --prefer-offline && printf "%s\n" "\$lock_hash" >"\$marker"; fi'
ExecStart=/bin/sh -lc 'exec pnpm dev --host 127.0.0.1 --port ${DEV_FRONTEND_PORT}'
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
  else
    systemctl disable --now rag-frontend-dev >/dev/null 2>&1 || true
  fi

  systemctl daemon-reload
  if [[ "$INSTALL_BACKEND" == "true" && "${DEV_MODE:-false}" != "true" ]]; then
    systemctl enable rag-llama-embedding
    systemctl restart rag-llama-embedding
    systemctl enable rag-backend
    systemctl restart rag-backend
    systemctl enable rag-index-worker
    systemctl restart rag-index-worker
  fi
  if [[ "${DEV_MODE:-false}" != "true" ]]; then
    local ai_entry ai_unit ai_enabled
    for ai_entry in \
      "rag-yomitoku:$INSTALL_AI_YOMITOKU" \
      "rag-face:$INSTALL_AI_FACE" \
      "rag-clip:$INSTALL_AI_CLIP" \
      "rag-whisper:$INSTALL_AI_WHISPER"; do
      ai_unit="${ai_entry%%:*}"
      ai_enabled="${ai_entry#*:}"
      if [[ "$ai_enabled" == "true" ]]; then
        systemctl enable "$ai_unit"
        systemctl restart "$ai_unit"
      else
        systemctl disable --now "$ai_unit" >/dev/null 2>&1 || true
      fi
    done
  fi
  if [[ "$INSTALL_FRONTEND" == "true" && "${DEV_MODE:-false}" == "true" ]]; then
    systemctl enable rag-frontend-dev >/dev/null
  fi
}

quiet_container_units() {
  systemctl disable --now console-getty.service >/dev/null 2>&1 || true
  systemctl reset-failed console-getty.service >/dev/null 2>&1 || true
}

bootstrap_container() {
  local repo_unpack_pid

  (run_timed_step "Unpacking repository" unpack_repo) &
  repo_unpack_pid="$!"
  run_timed_step "Installing base packages" install_base_packages
  run_timed_step "Installing yt-dlp (pip venv + daily update timer)" install_yt_dlp
  run_timed_step "Configuring timezone" configure_timezone
  run_timed_step "Preparing CUDA runtime" install_nvidia_cuda_toolkit
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    run_timed_step "Installing Docker" install_docker
  fi
  wait "$repo_unpack_pid"
  run_timed_step "Preparing persistent data directories" prepare_data_dirs
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    run_timed_step "Writing support services compose" write_support_compose
  fi
}

workers_container() {
  run_timed_step "Running parallel setup phase" run_parallel_setup_phase
  run_timed_step "Writing backend environment" write_backend_env
  run_timed_step "Writing AI worker environment" write_ai_env
  run_timed_step "Writing Caddy configuration" write_caddyfile
  run_timed_step "Configuring Samba" configure_samba
  run_timed_step "Writing systemd services" write_systemd_services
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
main "$@"
INSTALL
  chmod +x "$out"
}

configure_lxd_proxies() {
  log "Configuring LXD proxy devices"
  lxc config device remove "$LXD_CONTAINER_NAME" rag_http >/dev/null 2>&1 || true
  lxc config device remove "$LXD_CONTAINER_NAME" rag_https >/dev/null 2>&1 || true
  lxc config device remove "$LXD_CONTAINER_NAME" rag_app_custom >/dev/null 2>&1 || true
  lxc config device remove "$LXD_CONTAINER_NAME" rag_auth_custom >/dev/null 2>&1 || true
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    # AI ノードが外へ開けるのは AI ゲートウェイの 1 ポートだけ
    lxc config device remove "$LXD_CONTAINER_NAME" rag_app >/dev/null 2>&1 || true
    lxc config device remove "$LXD_CONTAINER_NAME" rag_auth >/dev/null 2>&1 || true
  else
    upsert_proxy "$LXD_CONTAINER_NAME" rag_app "$PUBLIC_BIND_ADDRESS" "$APP_SERVICE_PORT" "$APP_SERVICE_PORT"
    upsert_proxy "$LXD_CONTAINER_NAME" rag_auth "$PUBLIC_BIND_ADDRESS" "$AUTHENTIK_SERVICE_PORT" "$AUTHENTIK_SERVICE_PORT"
  fi
  if [[ "${AI_GATEWAY_ENABLED:-false}" == "true" ]]; then
    upsert_proxy "$LXD_CONTAINER_NAME" rag_ai "$PUBLIC_BIND_ADDRESS" "$AI_GATEWAY_PORT" "$AI_GATEWAY_PORT"
  else
    lxc config device remove "$LXD_CONTAINER_NAME" rag_ai >/dev/null 2>&1 || true
  fi
  # AI ノードに SMB は無い (FS_SMB_ENABLED は source_config で false に固定)
  # SMB clients (Windows in particular) only speak port 445, so the host
  # forwards it 1:1 when the share is enabled.
  if [[ "${FS_SMB_ENABLED:-false}" == "true" ]]; then
    upsert_proxy "$LXD_CONTAINER_NAME" rag_smb "$PUBLIC_BIND_ADDRESS" 445 445
  else
    lxc config device remove "$LXD_CONTAINER_NAME" rag_smb >/dev/null 2>&1 || true
  fi
}

run_install_bootstrap() {
  log "Running installer bootstrap inside LXD container"
  wait_for_lxd_container_ready
  lxc exec -t "$LXD_CONTAINER_NAME" -- env ASYNC_SETUP_TMUX=false bash /root/rag-container-install.sh --phase bootstrap
}

run_install_workers() {
  log "Running installer worker phase inside LXD container"
  # Clear TMUX so the worker phase can open its own dashboard after bootstrap ends.
  wait_for_lxd_container_ready
  lxc exec -t "$LXD_CONTAINER_NAME" -- env -u TMUX ASYNC_SETUP_TMUX=auto bash /root/rag-container-install.sh --phase workers
}

remove_dev_source_mount_if_present() {
  [[ "$DEV_MODE" == "true" ]] || return 0
  if lxc info "$LXD_CONTAINER_NAME" >/dev/null 2>&1; then
    lxc exec "$LXD_CONTAINER_NAME" -- systemctl stop rag-backend rag-index-worker rag-yomitoku rag-face rag-clip rag-whisper rag-frontend-dev >/dev/null 2>&1 || true
    lxc config device remove "$LXD_CONTAINER_NAME" dev-source >/dev/null 2>&1 || true
  fi
}

mount_dev_source() {
  [[ "$DEV_MODE" == "true" ]] || return 0
  local source_dir
  source_dir="$(realpath "$DEV_SOURCE_DIR")"
  [[ -d "$source_dir/apps" ]] || die "DEV_SOURCE_DIR does not look like this repo: $source_dir"

  log "Mounting host source into LXD: $source_dir -> /opt/rag-system"
  lxc exec "$LXD_CONTAINER_NAME" -- systemctl stop rag-backend rag-index-worker rag-yomitoku rag-face rag-clip rag-whisper rag-frontend-dev >/dev/null 2>&1 || true
  lxc config device remove "$LXD_CONTAINER_NAME" dev-source >/dev/null 2>&1 || true
  if ! lxc config device add "$LXD_CONTAINER_NAME" dev-source disk "source=$source_dir" path=/opt/rag-system shift=true >/dev/null 2>&1; then
    log "idmapped source mount failed; retrying without shift=true"
    lxc config device add "$LXD_CONTAINER_NAME" dev-source disk "source=$source_dir" path=/opt/rag-system >/dev/null
  fi
}

configure_dev_runtime() {
  [[ "$DEV_MODE" == "true" ]] || return 0
  log "Configuring dev runtime from mounted source"
  lxc exec "$LXD_CONTAINER_NAME" \
    --env RAG_AI_UNITS_ENABLED="$(ai_units_enabled)" \
    --env RAG_AI_UNITS_DISABLED="$(ai_units_disabled)" \
    -- bash -s <<'CONTAINER'
set -Eeuo pipefail

mkdir -p /var/lib/rag-system/dev/ai-worker-runtime /var/lib/rag-system/dev/backend-target
req_hash="$(sha256sum \
  /opt/rag-system/apps/ai-worker/requirements.txt \
  /opt/rag-system/apps/ai-worker/install_worker_requirements.py \
  /opt/rag-system/apps/ai-worker/requirements.lock \
  /opt/rag-system/apps/ai-worker/requirements-torch-pypi.txt \
  /opt/rag-system/apps/ai-worker/requirements-torch-cpu.txt \
  /opt/rag-system/apps/ai-worker/requirements-torch-cu126.txt \
  | sha256sum | awk '{print $1}')"
venv=/var/lib/rag-system/dev/ai-worker-venv
marker=/var/lib/rag-system/dev/ai-worker-requirements.sha256
if [[ ! -x "$venv/bin/python" || "$req_hash" != "$(cat "$marker" 2>/dev/null || true)" ]]; then
  # Recreate from scratch: an in-place reinstall keeps stale wheels that
  # already satisfy unpinned requirements (e.g. PyPI torchvision vs +cu126).
  rm -rf "$venv"
  python3 -m venv "$venv"
  "$venv/bin/python" -m pip install --upgrade pip wheel setuptools
  "$venv/bin/python" /opt/rag-system/apps/ai-worker/install_worker_requirements.py \
    --python "$venv/bin/python" \
    --requirements /opt/rag-system/apps/ai-worker/requirements.txt
  printf '%s\n' "$req_hash" >"$marker"
fi

pnpm_version="$(python3 - <<'PY'
import json
from pathlib import Path

pkg = json.loads(Path("/opt/rag-system/apps/frontend-web/package.json").read_text())
manager = pkg.get("packageManager", "pnpm@10.30.1")
print(manager.split("@", 1)[1] if manager.startswith("pnpm@") else "10.30.1")
PY
)"
if ! command -v pnpm >/dev/null 2>&1 || [[ "$(pnpm --version)" != "$pnpm_version" ]]; then
  npm install -g "pnpm@${pnpm_version}"
fi
if [[ -L /opt/rag-system/apps/frontend-web/node_modules || -f /opt/rag-system/apps/frontend-web/node_modules ]]; then
  rm -f /opt/rag-system/apps/frontend-web/node_modules
fi
mkdir -p /opt/rag-system/apps/frontend-web/node_modules /var/lib/rag-system/dev/pnpm-store

  docker rm -f rag-frontend-dev >/dev/null 2>&1 || true
  systemctl daemon-reload
  # shellcheck disable=SC2086 # ユニット名リストは意図的に単語分割する
  systemctl enable rag-backend rag-index-worker rag-frontend-dev ${RAG_AI_UNITS_ENABLED:-} >/dev/null
  if [[ -n "${RAG_AI_UNITS_DISABLED:-}" ]]; then
    systemctl disable --now ${RAG_AI_UNITS_DISABLED} >/dev/null 2>&1 || true
  fi
  caddy validate --config /etc/caddy/Caddyfile
  systemctl reload caddy || systemctl restart caddy
CONTAINER
}

build_dev_backend() {
  [[ "$DEV_MODE" == "true" ]] || return 0
  log "Building backend from mounted source"
  lxc exec "$LXD_CONTAINER_NAME" -- bash -lc '
    source "$HOME/.cargo/env" 2>/dev/null || true
    cd /opt/rag-system/apps/backend-rs
    CARGO_TARGET_DIR=/var/lib/rag-system/dev/backend-target cargo build --release --bins
  '
}

DEV_PARALLEL_LOG_DIR=""
DEV_PARALLEL_JOB_NAMES=()
DEV_PARALLEL_JOB_PIDS=()

dev_async_prepare_logs() {
  DEV_PARALLEL_LOG_DIR="$(mktemp -d /tmp/rag-system-dev-setup.XXXXXX)"
  DEV_PARALLEL_JOB_NAMES=()
  DEV_PARALLEL_JOB_PIDS=()
  mkdir -p "$DEV_PARALLEL_LOG_DIR"
  ln -sfn "$DEV_PARALLEL_LOG_DIR" /tmp/rag-system-dev-setup-current
  : >"$DEV_PARALLEL_LOG_DIR/status.log"
  log "Parallel dev setup logs: $DEV_PARALLEL_LOG_DIR"
}

dev_async_job_log() {
  printf '%s/%s.log\n' "$DEV_PARALLEL_LOG_DIR" "$1"
}

run_dev_async_job() {
  local name="$1"
  shift
  local logfile statusfile pid
  logfile="$(dev_async_job_log "$name")"
  statusfile="$DEV_PARALLEL_LOG_DIR/${name}.status"
  DEV_PARALLEL_JOB_NAMES+=("$name")

  (
    set -Eeuo pipefail
    DEV_JOB_STARTED_NS="$(now_ns)"

    dev_async_job_exit() {
      local rc="$?"
      local ended_ns elapsed_ns ended state
      ended_ns="$(now_ns)"
      elapsed_ns=$((ended_ns - DEV_JOB_STARTED_NS))
      ended="$(date +'%Y-%m-%dT%H:%M:%S%z')"
      if (( rc == 0 )); then
        state="completed"
      else
        state="failed"
      fi
      printf '\n[%s] job %s %s in %s (rc=%s)\n' "$ended" "$name" "$state" "$(format_duration_ns "$elapsed_ns")" "$rc"
      printf '%s\t%s\t%s\t%s\n' "$rc" "$DEV_JOB_STARTED_NS" "$ended_ns" "$elapsed_ns" >"$statusfile"
      printf '%s %s rc=%s duration=%s log=%s\n' "$ended" "$name" "$rc" "$(format_duration_ns "$elapsed_ns")" "$logfile" >>"$DEV_PARALLEL_LOG_DIR/status.log"
    }
    trap dev_async_job_exit EXIT

    printf '[%s] job %s started\n' "$(date +'%Y-%m-%dT%H:%M:%S%z')" "$name"
    "$@"
  ) >"$logfile" 2>&1 &
  pid="$!"
  DEV_PARALLEL_JOB_PIDS+=("$pid")
  log "Started $name job (pid $pid, log $logfile)"
}

abort_dev_async_jobs() {
  local pid
  for pid in "${DEV_PARALLEL_JOB_PIDS[@]}"; do
    kill "$pid" >/dev/null 2>&1 || true
  done
}

wait_dev_async_jobs() {
  local index name pid logfile statusfile rc failed elapsed_ns
  failed=0
  for index in "${!DEV_PARALLEL_JOB_PIDS[@]}"; do
    name="${DEV_PARALLEL_JOB_NAMES[$index]}"
    pid="${DEV_PARALLEL_JOB_PIDS[$index]}"
    logfile="$(dev_async_job_log "$name")"
    statusfile="$DEV_PARALLEL_LOG_DIR/${name}.status"
    elapsed_ns=""
    if wait "$pid"; then
      if [[ -f "$statusfile" ]]; then
        IFS=$'\t' read -r _ _ _ elapsed_ns <"$statusfile" || true
      fi
      if [[ -n "${elapsed_ns:-}" ]]; then
        log "$name job completed in $(format_duration_ns "$elapsed_ns")"
      else
        log "$name job completed"
      fi
    else
      rc="$?"
      failed=1
      if [[ -f "$statusfile" ]]; then
        IFS=$'\t' read -r _ _ _ elapsed_ns <"$statusfile" || true
      fi
      if [[ -n "${elapsed_ns:-}" ]]; then
        log "$name job failed after $(format_duration_ns "$elapsed_ns") with exit code $rc. Last 80 log lines:"
      else
        log "$name job failed with exit code $rc. Last 80 log lines:"
      fi
      tail -n 80 "$logfile" >&2 || true
      abort_dev_async_jobs
      break
    fi
  done

  if (( failed != 0 )); then
    log "Parallel dev setup failed. Full logs are in $DEV_PARALLEL_LOG_DIR"
    return 1
  fi

  log "Parallel dev setup jobs completed"
}

run_dev_parallel_phase() {
  [[ "$DEV_MODE" == "true" ]] || return 0

  dev_async_prepare_logs
  run_dev_async_job dev-runtime configure_dev_runtime
  run_dev_async_job dev-backend build_dev_backend
  wait_dev_async_jobs
}

start_dev_services() {
  [[ "$DEV_MODE" == "true" ]] || return 0
  log "Starting dev services"
  lxc exec "$LXD_CONTAINER_NAME" \
    --env RAG_AI_UNITS_ENABLED="$(ai_units_enabled)" \
    --env RAG_AI_UNITS_DISABLED="$(ai_units_disabled)" \
    -- bash -s <<'CONTAINER'
set -Eeuo pipefail

systemctl unmask rag-llama-embedding.service >/dev/null 2>&1 || true
systemctl daemon-reload
systemctl enable rag-llama-embedding.service >/dev/null 2>&1 || true
# shellcheck disable=SC2086 # ユニット名リストは意図的に単語分割する
systemctl enable rag-backend rag-index-worker rag-frontend-dev ${RAG_AI_UNITS_ENABLED:-} >/dev/null 2>&1 || true
if [[ -n "${RAG_AI_UNITS_DISABLED:-}" ]]; then
  systemctl disable --now ${RAG_AI_UNITS_DISABLED} >/dev/null 2>&1 || true
fi
systemctl restart rag-llama-embedding.service rag-backend.service rag-index-worker.service rag-frontend-dev.service ${RAG_AI_UNITS_ENABLED:-}
CONTAINER
}

print_summary() {
  local data_summary
  if [[ -n "${RAG_DATA_DIR:-}" ]]; then
    data_summary="Data directory: $RAG_DATA_DIR (mounted at $RAG_CONTAINER_DATA_DIR)"
  else
    data_summary="Data directory: inside LXD container at $RAG_CONTAINER_DATA_DIR"
  fi

  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    local gateway_url service upstream
    gateway_url="http://$PUBLIC_BIND_ADDRESS:$AI_GATEWAY_PORT"
    cat <<EOF

AI node deployment complete (RAG_NODE_ROLE=ai).

AI gateway:    $gateway_url   (GET /healthz is open; everything else needs X-Internal-Token)
$data_summary

Register these on the MAIN node (管理画面 → AI設定 → AIサービス エンドポイント),
one row per service, with a group name that is NOT used by the main node's GPU (e.g. remote1):
EOF
    while read -r service upstream; do
      [[ -n "$service" ]] || continue
      printf '  %-9s %s/%s\n' "$service" "$gateway_url" "$service"
    done < <(ai_gateway_services)
    cat <<EOF

Check from the main node:
  curl -fsS $gateway_url/healthz
  curl -fsS -H "X-Internal-Token: \$FS_INTERNAL_API_TOKEN" $gateway_url/ollama/api/version

Useful commands:
  lxc exec $LXD_CONTAINER_NAME -- systemctl status caddy ollama rag-yomitoku rag-face rag-clip rag-whisper

EOF
    return
  fi

  if [[ "$DEV_MODE" == "true" ]]; then
    cat <<EOF

Dev deployment is using a host source mount.

App URL:       $APP_PUBLIC_URL
Authentik URL: $AUTHENTIK_PUBLIC_URL
App upstream:  $PUBLIC_BIND_ADDRESS:$APP_SERVICE_PORT
Auth upstream: $PUBLIC_BIND_ADDRESS:$AUTHENTIK_SERVICE_PORT
$data_summary

Useful commands:
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-backend
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-yomitoku
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-frontend-dev

EOF
    return
  fi

  cat <<EOF

Deployment files were pushed into LXD; no host directory was mounted.
The cloned installer directory can be removed after deployment.

App URL:       $APP_PUBLIC_URL
Authentik URL: $AUTHENTIK_PUBLIC_URL
App upstream:  $PUBLIC_BIND_ADDRESS:$APP_SERVICE_PORT
Auth upstream: $PUBLIC_BIND_ADDRESS:$AUTHENTIK_SERVICE_PORT
$data_summary

Initial Authentik admin:
  username: akadmin
  password: see AUTHENTIK_BOOTSTRAP_PASSWORD in $CONFIG_FILE

Useful commands:
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-backend
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-yomitoku
  lxc exec $LXD_CONTAINER_NAME -- docker compose -p ragstack -f /opt/rag-system/deploy/support-services/docker-compose.yml ps

EOF
}

main() {
  local setup_started_ns
  setup_started_ns="$(now_ns)"

  run_timed_step "Validating setup inputs" ensure_config
  run_timed_step "Checking required tools" require_tools
  run_timed_step "Loading configuration" source_config
  run_timed_step "Ensuring native-stack assets" ensure_native_stack_assets
  run_timed_step "Ensuring web assets" ensure_web_assets
  run_timed_step "Persisting generated secrets" persist_generated_secrets
  run_timed_step "Launching or reusing LXD container" launch_container
  run_timed_step "Configuring LXD data mount" configure_lxd_data_mount
  if [[ "$DEV_MODE" == "true" ]]; then
    run_timed_step "Removing dev source mount" remove_dev_source_mount_if_present
  fi
  run_timed_step "Configuring LXD proxy devices" configure_lxd_proxies
  run_timed_step "Packing and pushing installer support files" push_payload_support_files
  run_timed_step "Running archive build and container install in parallel" run_payload_parallel_phase
  run_timed_step "Running container worker phase" run_install_workers
  if [[ "$DEV_MODE" == "true" ]]; then
    run_timed_step "Mounting dev source" mount_dev_source
    run_timed_step "Running dev parallel setup" run_dev_parallel_phase
    run_timed_step "Starting dev services" start_dev_services
  fi
  print_summary
  log "Setup flow completed in $(format_duration_ns "$(( $(now_ns) - setup_started_ns ))")"
}


# ============================================================== settings ====
# 設定リファレンス。レジストリ表 (settings_table) から自動生成するので
# 実装と一覧が乖離しない。
#   ./async-setup.sh settings          一覧表示
#   ./async-setup.sh settings --toml   コメント付き TOML リファレンスを出力
cmd_settings() {
  local mode="${1:-list}"
  local name dests default desc dest_label

  case "$mode" in
    --toml)
      cat <<'HEADER'
# =============================================================================
# RAG System 設定リファレンス (./async-setup.sh settings --toml で自動生成)
#
# - キー名がそのまま設定名。TOML のセクションは整理用で意味を持たない
#   (どのセクションに書いてもよい。セクション無しでもよい)。
# - [env] セクションだけは特別で、この表に無い環境変数を自由に定義して
#   コンテナ / backend.env / ai-worker.env へ伝搬できる。
# - "自動生成" の秘密は初回セットアップで <設定名>.secrets.env に保存される。
# =============================================================================

HEADER
      while IFS='|' read -r name dests default desc; do
        [[ -z "$name" || "$name" == '#'* ]] && continue
        case "$default" in
          '!secret:'*) default='(自動生成)' ;;
          '!code')     default='(自動導出)' ;;
        esac
        if [[ "$dests" == *x* ]]; then
          printf '## %s (生成ファイル内の導出値 -- 設定不可)\n#%s = "%s"\n\n' "$desc" "$name" "$default"
        else
          printf '## %s\n#%s = "%s"\n\n' "$desc" "$name" "$default"
        fi
      done < <(settings_table)
      ;;
    list|*)
      printf '設定一覧 (書き込み先: h=ホストのみ c=コンテナ b=backend.env a=ai-worker.env x=自動導出)\n'
      printf 'TOML リファレンス出力: ./async-setup.sh settings --toml\n\n'
      while IFS='|' read -r name dests default desc; do
        [[ -z "$name" || "$name" == '#'* ]] && continue
        case "$default" in
          '!secret:'*) default='(自動生成)' ;;
          '!code')     default='(自動導出)' ;;
          '')          default='(空)' ;;
        esac
        printf '%s [%s] 既定: %s\n    %s\n' "$name" "$dests" "$default" "$desc"
      done < <(settings_table)
      ;;
  esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  if [[ "$SETTINGS_MODE" == "true" ]]; then
    cmd_settings "${SETTINGS_ARGS[@]:-}"
    exit 0
  fi
  main "$@"
fi
