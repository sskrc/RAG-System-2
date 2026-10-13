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
# 補助 Python は scripts/setup/*.py に分離してある (ホスト側は $SCRIPT_DIR、
# コンテナ側インストールスクリプトは展開済みの /opt/rag-system 経由で呼ぶ)。
# 設定ファイルは TOML。.env は、それしか無いときだけ使う (従来互換)。どちらも
# 無い新しいクローンでは TOML をテンプレートから作る (PA-296。以前は .env を
# 探して「Config file not found」で止まり、テンプレートのコピーに届かなかった)。
if [[ $# -gt 0 ]]; then
  CONFIG_FILE="$1"
elif [[ "$DEV_MODE" == "true" ]]; then
  if [[ ! -f "rag-dev.toml" && ( -f "rag-dev.env" || ( -f "rag-deploy.env" && ! -f "rag-deploy.toml" ) ) ]]; then
    CONFIG_FILE="rag-dev.env"
  else
    CONFIG_FILE="rag-dev.toml"
  fi
else
  if [[ ! -f "rag-deploy.toml" && -f "rag-deploy.env" ]]; then
    CONFIG_FILE="rag-deploy.env"
  else
    CONFIG_FILE="rag-deploy.toml"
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
#               b=backend.env にも書く (rag-backend)
#               a=ai-worker.env にも書く (rag-yomitoku / rag-face / rag-clip)
#               i=index-worker.env にも書く (rag-index-worker)
#               w=whisper.env にも書く (rag-whisper)
#               l=embedding.env にも書く (rag-llama-embedding)
#               x=特殊 (専用ロジックで生成される。文書化のための行)
#               a / i / w / l は、そのプロセスが読む名前にだけ付ける。各ユニットは
#               自分の env ファイルしか読まないので、付けなければ値は届かず、付けすぎれば
#               要らない値 (鍵を含む) が届く (security-review-2026-10-06.md SR-37)。
#               scripts/check-settings-registry.sh の (e) が突き合わせる
#   デフォルト: 文字列。$VAR 参照は解決時に展開される。特殊値:
#     !secret:N = 未設定なら rand_b64 N で自動生成し設定ファイル側へ永続化
#                 (resolve_setup_secrets。コンテナにも写しを置き、ホストに無ければ読み戻す)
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
APP_PUBLIC_URL|cb|http://100.89.33.65:28080|アプリの公開URL (ブラウザがアクセスするURL。バックエンドはログアウト後の戻り先にも使う)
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
ALLOW_DATA_MOUNT_CHANGE|h|false|true のときだけ、コンテナの既存のデータのマウント (rag-data) を外す・別のディレクトリに差し替える。RAG_DATA_DIR が空になった・変わったのに false なら止まる (設定の取り違えで、空のデータディレクトリのまま全サービスが作り直されるのを防ぐ)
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
INSTALL_AI_WHISPER|c|$INSTALL_AI_WORKER|文字起こしサービス rag-whisper (port 8604、要INSTALL_BACKEND。RAG_NODE_ROLE=ai では whisper_service と変換の仲介 rag_convert_run だけを単体ビルドする)
INSTALL_OLLAMA|c|true|Ollama (チャット/キャプションLLM) をインストールするか
INSTALL_NVIDIA_CUDA_TOOLKIT|c|false|CUDA Toolkit をコンテナに導入するか
AUTHENTIK_IMAGE|c|ghcr.io/goauthentik/server:2026.5.2@sha256:3ddf09bbf69ded6a9634ecd753a01608d477f811e99bb5ffe9fc2ef7ad1c6581|Authentik サーバのコンテナイメージ (image:tag@sha256:ダイジェスト。ダイジェストの無い値はタグの指す中身をそのまま pull し、セットアップが警告する)
AUTHENTIK_OUTPOST_IMAGE|c|ghcr.io/goauthentik/ldap:2026.5.2|Authentik LDAP outpost のイメージ (Authentik の worker が自分で pull する。ダイジェストは付けない: Authentik はこの値が動いているイメージのタグに無いとコンテナを作り直すので、ダイジェスト付きでは作り直し続けるおそれがある)
AUTHENTIK_OUTPOST_IMAGE_DIGEST|c|sha256:854f32f92a863f8c4ed6c273c8b696579f40135690254658ede8a52b90d92683|AUTHENTIK_OUTPOST_IMAGE のダイジェスト (sha256:...。タグの指す索引のダイジェスト)。アウトポストが作られた後に、動いている像のダイジェストとこの値を照合し、違えば警告する (止めはしない)。AUTHENTIK_OUTPOST_IMAGE のタグを変えたら取り直す。空なら照合しない
AUTHENTIK_POSTGRES_IMAGE|c|docker.io/library/postgres:16.15-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea|Authentik 用 PostgreSQL イメージ (image:tag@sha256:ダイジェスト。メジャー版 16 のまま上げる)
AUTHENTIK_WAIT_TIMEOUT_SECONDS|c|900|Authentik 起動待ちのタイムアウト秒
QDRANT_IMAGE|c|docker.io/qdrant/qdrant:v1.19.1@sha256:12364fe851b9f17356fc88189fc06d1b521262e04659ec7345975b00c9246a10|Qdrant (ベクトルDB) のイメージ (image:tag@sha256:ダイジェスト)
COLLABORA_IMAGE|c|docker.io/collabora/code:26.04.4.1.1@sha256:1efda3043e8b9cb437d1b6c6efe20cc3753760e634de012b8dac391da488bf97|Collabora Online (Office編集) のイメージ (image:tag@sha256:ダイジェスト)
AUTHENTIK_BOOTSTRAP_USERNAME|c|akadmin|Authentik 初期管理者ユーザー名
AUTHENTIK_BOOTSTRAP_EMAIL|c|admin@example.com|Authentik 初期管理者メール
OIDC_APP_NAME|c|RAG System|Authentik に作る OIDC アプリ名
OIDC_CLIENT_ID|c|rag-system|OIDC クライアントID
OIDC_ADMIN_GROUP|c|RAG-Admin|セットアップが Authentik に作る管理者グループ (FS_OIDC_ADMIN_ROLES の既定もこれ)
OIDC_USER_GROUP|c|RAG-User|一般ユーザーの Authentik グループ
AUTHENTIK_LDAP_PROVIDER_NAME|c|RAG LDAP Provider|LDAP プロバイダ表示名
AUTHENTIK_LDAP_APP_NAME|c|RAG LDAP|LDAP アプリ表示名
AUTHENTIK_LDAP_OUTPOST_NAME|c|RAG LDAP Outpost|LDAP outpost 表示名
AUTHENTIK_LDAP_BASE_DN|cb|DC=rag,DC=local|LDAP ベースDN (sssd/SMB のID解決に使用)
AUTHENTIK_LDAP_UID_START|cb|10000|LDAP が払い出す UID の開始値 (backend はこれより下の uid にログインさせない。開始値から 100 万までが利用者の範囲で、2000000 を超えると止まる。systemd の動的な uid の 61184〜65519 は範囲から外れ、その番号を持つ利用者はログインできない)
AUTHENTIK_LDAP_GID_START|c|2000000|LDAP が払い出すグループの GID の開始値。利用者の UID の範囲 (AUTHENTIK_LDAP_UID_START から) より 100 万以上上にする (重なると、主グループの番号が管理者グループと同じ利用者が出る)
AUTHENTIK_LDAP_BIND_USERNAME|c|ldap-bind|sssd が使う LDAP バインドユーザー
AUTHENTIK_LDAP_SEARCH_MODE|c|direct|LDAP 検索モード
AUTHENTIK_LDAP_BIND_MODE|c|direct|LDAP バインドモード
FS_API_PORT|cbai|3000|バックエンド API のポート (コンテナ内。INTERNAL_BACKEND_API_URL の既定もこれから作る)
FS_API_BIND_HOST|cb|127.0.0.1|バックエンド API のバインドアドレス
FS_MOUNT_POINT|cb|/mnt/rag|FUSE ファイルシステムのマウントポイント
FS_SYSTEM_CONFIG_DB|cb|$RAG_CONTAINER_DATA_DIR/system/system_config.db|システム設定 SQLite のパス
FS_BACKENDS|cb|!code|ストレージバックエンド定義 (JSON配列。既定はデータDir配下のobjectストア)
FS_AUTH_ENABLED|cb|true|認証を有効にするか (false は開発用)
ALLOW_NO_AUTH_REMOTE|h|false|true のときだけ、無認証の構成 (FS_AUTH_ENABLED=false) をループバック以外の PUBLIC_BIND_ADDRESS に出す。そのアドレスに届く全員が管理者として全 API に入れる。false なら止まる
FS_NO_AUTH_UID|cb|1000|認証無効時に全リクエストが名乗る UID。この UID が唯一の運用者になるため管理者として扱われる (0 は指定不可)
FS_AI_PROCESSING_ENABLED|cb|true|AI処理 (インデックス等) の全体スイッチ
FS_IMAGE_AI_PROCESSING_ENABLED|cb|true|画像のAI処理を有効にするか
FS_MEDIA_CONVERSION_ENABLED|cb|true|メディア変換 (動画/音声トランスコード) を有効にするか
FS_IMAGE_UPSCALE_ENABLED|cb|true|画像アップスケール機能を有効にするか
FS_AI_CHAT_FULL_ACCESS_ENABLED|cb|true|AI チャットの「フルアクセス」(編集・移動・削除・取得・変換を確認なしで実行するモード) をユーザーが選べるようにするか。false なら全操作が都度確認になる。バックアップと編集前 read 強制はどちらでも効く
FS_AI_CHAT_YTDLP_ENABLED|cb|true|AI チャットに yt-dlp のツール (動画の情報・検索・ダウンロード) を出すか。オンでも、外部サイトへの要求は 1 回ずつ確認待ちになる。false ならツールの一覧から外す
FS_CODE_SANDBOX_ENABLED|cb|false|AI チャットの run_code (Python をコンテナで実行し、計算結果とグラフを返す) を有効にするか。docker と CODE_SANDBOX_IMAGE の像が要る
FS_CODE_SANDBOX_IMAGE|cb|rag-code-sandbox:1|run_code が走らせるコンテナイメージ (deploy/code-sandbox/Dockerfile から setup がビルドする)
FS_CODE_SANDBOX_TIMEOUT_SECS|cb|30|run_code 1 回の実行を打ち切るまでの秒数
FS_CODE_SANDBOX_MEMORY_MB|cb|1024|run_code のコンテナに与えるメモリ上限 (MB)。swap も同値に固定する
FS_CODE_SANDBOX_CPUS|cb|1.0|run_code のコンテナに与える CPU 数 (docker --cpus)
FS_CODE_SANDBOX_PIDS|cb|128|run_code のコンテナ内プロセス数の上限 (fork 爆弾よけ)
FS_CODE_SANDBOX_TMPFS_MB|cb|64|run_code のコンテナで書ける /tmp (tmpfs) の大きさ (MB)
FS_CODE_SANDBOX_WORKSPACE_MB|cb|128|run_code が作業ディレクトリ (/workspace) に書ける量 (MB)。作業ディレクトリは実行ごとの tmpfs で、渡した入力の分はこれとは別に足す
FS_CODE_SANDBOX_MAX_OUTPUT_FILES|cb|8|run_code が /workspace/out に残した成果物を受け取る件数の上限
FS_CODE_SANDBOX_MAX_OUTPUT_BYTES|cb|8388608|run_code の成果物の合計バイト上限
FS_CODE_SANDBOX_MAX_INPUT_BYTES|cb|33554432|run_code に渡す input_files の合計バイト上限
FS_CODE_SANDBOX_MAX_CONCURRENT|cb|2|run_code のコンテナをサーバー全体で同時に走らせる数の上限。超えた分は 1 回分の制限時間 + 30 秒まで待ち、空かなければ断る
FS_CODE_SANDBOX_MAX_CONCURRENT_PER_USER|cb|1|run_code のコンテナを 1 人が同時に走らせる数の上限 (会話・サブエージェントをまたいで数える)
FS_CODE_SANDBOX_SAVE_ENABLED|cb|false|run_code の成果物をストレージへ書き戻せるようにするか。true でも save_outputs を明示したときだけで、必ず確認待ち操作になる
FS_EXTERNAL_SERVICES|cb||ビューアとサーバーが外部ホストへ出るのを許可するかとその宛先 (JSON: enabled/services/drawioUrl/plantumlUrl/mapTileUrl/mapTileAttribution/soundfontUrl/geocodingUrl)。空=既定 (draw.io / plantuml.com / OpenStreetMap / WebAudioFont / nominatim.openstreetmap.org)。geocodingUrl はサーバーが写真の GPS 座標 (小数 5 桁) を送る逆ジオコーディングの宛先で、services.geocoding=false か空欄で止まる。閉域網では {"enabled":false} にすると各ビューアが無言で失敗せず理由を表示し、逆ジオコーディングも送らない
FS_YOMITOKU_OCR_ENABLED|cb|true|Yomitoku OCR を有効にするか
FS_WHISPER_TRANSCRIPTION_ENABLED|cb|true|Whisper 文字起こしを有効にするか
FS_AUDIT_LEVEL|cb|write|FUSE 監査ログの粒度 (off / write=変更操作のみ / all=lookup・open・read・access も記録。all は読み取り 1 回ごとに 1 行増える)
FS_ATTR_TTL_SECONDS|cb|1|FUSE がカーネルに許すメタデータ (dentry / 属性) キャッシュの秒数。既定 1 は意図的に短い — Web API / WebDAV / SMB / ワーカーも同じメタデータを書き、書いてもカーネルのキャッシュは無効化されないため、この値がマウントとそれらの食い違う最大時間になる。マウントが唯一の書き手である構成でだけ上げる (getattr / lookup が 1 回ごとに 3 クエリ引くので、読み取り中心の木ではメタデータ問い合わせが桁で減る)。上限 3600
FS_ATTR_CACHE_PRIVATE|cb|false|dentry と属性を FS_ATTR_TTL_SECONDS の間カーネルにキャッシュさせるか。カーネルのキャッシュは全ユーザー共有で、既定 false では他人の名前を当てたユーザー (アプリの利用者でないローカルのアカウントを含む) に存在・大きさ・時刻が見えないように毎回問い合わせる (lookup / stat が数倍〜数十倍遅くなる)。ACL で * に Read のあるものも同じ (* が当たるのはアプリの利用者だけのため)。マウントを使うユーザーが 1 人だけの構成で true にする。無認証の構成でも同じ (運用者が引いた名前を、ほかのローカルのアカウントがキャッシュから stat できるため)
FS_LOG_FORMAT|cbiwl|text|バックエンド/ワーカーのログ形式 (text=人が読む形式 / json=tracing の JSON フォーマッタ)。レベルは RUST_LOG (既定 info)
RAG_AUDIT_LOG_RETENTION_DAYS|cb|365|監査ログを保持する日数 (これより古い行は起動時に削除)
RAG_STARTUP_BENCHMARKS|cb|auto|起動時の AI モデルベンチマーク (auto=モデル/エンドポイント/バイナリが前回と同じなら 7 日間は前回結果を再利用 / always=起動と設定保存のたびに全モデルを読み込んで実行 / off=実行しない)
FS_THUMBNAIL_WORKERS|cb||サムネイル生成の並列数 (空=自動)
FS_MEDIA_JOB_SLOTS|cbiw||ffmpeg/ImageMagick を同時に走らせる本数 (空=CPU数の半分、2〜8)。変換ツール(画像→動画/音声)が最優先で (ただし枠の半分まで)、その次がサムネイル・プレビュー、最後がRAG/インデックスの抽出
FS_THUMBNAIL_FFMPEG_HWACCEL|cb|auto|ffmpeg HWアクセラレーション (auto/none/cuda/vaapi)
RAG_FFMPEG_HWACCEL|cb|auto|メディア変換/フレーム抽出の ffmpeg HWアクセラレーション (auto=実プローブ / none / cuda / vaapi)
FS_PHOTO_EXPLORER_ENABLED|cb|true|写真エクスプローラ機能を有効にするか
PHOTO_FACE_DETECTION_ENABLED|cba|true|写真の顔検出を有効にするか
PHOTO_DERIVATIVE_GENERATION_ENABLED|cb|true|写真の派生画像 (プレビュー) 生成を有効にするか
PHOTO_HEIC_HIGH_QUALITY_ENABLED|cb|true|HEIC の高品質変換を有効にするか
PHOTO_PREVIEW_MAX_EDGE|cb|1280|プレビュー画像の最大辺ピクセル (SVG/PSD等のフォールバック用)
PHOTO_PREVIEW_WEBP_QUALITY|cb|80|プレビュー WebP の品質
PHOTO_PREVIEW_VIDEO_CRF|cb|63|動画プレビューの CRF (0〜63、大きいほど低画質で小さい。63 が最小)
PHOTO_SIMILARITY_DETECTION_ENABLED|cba|true|類似写真検出を有効にするか
PHOTO_SEMANTIC_SEARCH_ENABLED|cba|true|写真の意味検索 (CLIP テキスト→画像) を有効にするか
PHOTO_VIDEO_ANALYSIS_ENABLED|cb|true|動画のフレーム解析を有効にするか
PHOTO_PREVIEW_WORKERS|cb||プレビュー生成ワーカーの並列数 (空=CPU数から自動、上限4)
PHOTO_PREVIEW_CACHE_DIR|cb||プール外のファイル (fs・Google Drive のバックエンド) のプレビューの置き場 (空=コンテナのデータディレクトリの cache/photo-previews)。バックエンドだけの 0700 のディレクトリでなければ使わない。/tmp の決まった名前は、ローカルの利用者が先に作れた
PHOTO_HEIC_HIGH_QUALITY_CACHE_DIR|cb||プール外のファイルの HEIC 高品質変換の置き場 (空=コンテナのデータディレクトリの cache/photo-heic-high-quality)。PHOTO_PREVIEW_CACHE_DIR と同じく、バックエンドだけのディレクトリでなければ使わない
FS_ALLOW_SHARING|cb|true|ユーザー間共有を許可するか
FS_ALLOW_PUBLISHING|cb|true|外部公開リンクを許可するか
FS_SMB_ENABLED|cb|false|SMB (Samba) 共有を有効にするか
FS_SMB_SHARE_NAME|cb|rag|SMB 共有名
FS_DEFAULT_LANGUAGE|cb|ja|UI の既定言語
FS_OIDC_ADMIN_ROLES|cb|$OIDC_ADMIN_GROUP|管理者とみなす OIDC ロール (カンマ区切り。既定は OIDC_ADMIN_GROUP。片方だけ変えると管理者が誰もいなくなるので、別名にするときは両方を書く)
FS_CORS_ALLOWED_ORIGINS|cb||CORS で許可するオリジン (カンマ区切り。空=クロスオリジンを許可しない)
FS_PHYSICAL_STORAGE_ACL_BYPASS|cb|false|物理ストレージ inode の ACL 判定を丸ごとバイパスする (単一テナント/共有バックエンド向け。true にすると利用者間のアクセス制御が効かなくなる)
FS_WEBDAV_AUTH_CACHE_SECONDS|cb|60|WebDAV の認証結果をキャッシュする秒数
FS_UPLOAD_TEMP_DIR|cb|$RAG_CONTAINER_DATA_DIR/tmp/uploads|チャンクアップロードの一時ディレクトリ (プールと同じディスクに置くと取り込みが rename で済む。/tmp は tmpfs = メモリ)
FS_COLLABORA_INTERNAL_URL|cb|http://127.0.0.1:${APP_SERVICE_PORT}|バックエンドから見た Collabora の入口URL
FS_COLLABORA_UPSTREAM_URL|cb|http://127.0.0.1:9980|cool.html 取得に使う Collabora 直結URL
FS_COLLABORA_ACCEPT_INVALID_CERTS|cb|false|Collabora へ接続するときサーバ証明書の検証を無効にする (自己署名証明書を張った構成用)
FS_EDITOR_COLLAB_MAX_BYTES|cb|8388608|テキストの共同編集で開けるファイルの上限バイト数 (超えるファイルには共同編集のセッションを作らない。プレビューで編集できるのも 8 MiB まで)
FS_WOPI_CALLBACK_URL|cb|http://host.docker.internal:${APP_SERVICE_PORT}|Collabora からの WOPI コールバックURL
QDRANT_URL|cbi|http://127.0.0.1:6333|Qdrant の接続URL
QDRANT_API_KEY|cbi|!secret:36|Qdrant の APIキー (自動生成。compose の qdrant と backend.env に渡す。/healthz だけはキー無しで通る)
RAG_COLLECTION_NAME|cbi|rag_units_v3|Qdrant のコレクション名
PHOTO_CLIP_COLLECTION_NAME|cb|photo_clip_v1|写真の画像ベクトル用 Qdrant コレクション名
AI_WORKER_HOST|ca|127.0.0.1|AIサービス (yomitoku/face/clip) のバインドアドレス
AI_WORKER_PORT|ca|8000|AIサービスの既定ポート (通常はユニットごとの 8601-8603 が優先)
AI_WORKER_TORCH_INDEX_URL|c|auto|torch を取得するインデックス (auto=GPU から自動判定 / pypi / cpu / cu126)。選んだ組み合わせのハッシュ付きの一覧 (apps/ai-worker/locks) で入れる。一覧の無い組み合わせや自前の URL では止まる
AI_WORKER_ONNXRUNTIME_PACKAGE|c|auto|onnxruntime の配布指定 (auto/cpu/cuda/gpu)。openvino は Python 3.14 の wheel が無く一覧が無いので止まる (auto は Intel のアクセラレータでも CPU 版)
AI_WORKER_ONNXRUNTIME_INDEX_URL|c|auto|onnxruntime の wheel インデックス (auto/default/none/pypi/cuda12)。cu126 の torch とだけ cuda12 を組み合わせられる
AI_WORKER_MAX_INFERENCE_BATCH|ca|16|AIサービスが 1 回の推論でまとめる最大件数
AI_WORKER_IDLE_RESTART_SECONDS|ca|600|完全アイドルがこの秒数続いたら自己再起動してメモリをOSへ返す (0以下=無効)
AI_WORKER_MODEL_IDLE_TIMEOUT|ca|120|読み込んだモデルをこの秒数使わなかったら外して (V)RAM を返す (0 以下=外さない)
AI_WORKER_MAX_IDLE_RSS_MB|ca|2048|アンロード後の RSS がこの MB を超えていたら自己再起動 (0=無効)
AI_WORKER_DROP_FILE_CACHE|ca|true|アンロード後にモデルファイルのページキャッシュを落とす
AI_WORKER_MODEL_CACHE_DIRS|ca||モデルキャッシュのディレクトリ (os.pathsep 区切り。空=~/.cache 配下の既定)
RAG_NATIVE_STACK_ROOT|cbiwl|/opt/rag-system/native-stack|native-stack (プレビルドバイナリ+モデル) のルート
RAG_NATIVE_SOURCE_ROOT|cbiwl|$RAG_NATIVE_STACK_ROOT/native|native ソースツリーの場所
RAG_NATIVE_BUILD_ROOT|cbiwl|$RAG_NATIVE_STACK_ROOT/build|native ビルド作業ディレクトリ
RAG_NATIVE_WORK_ROOT|cbiwl|$RAG_NATIVE_STACK_ROOT/work|native 一時作業ディレクトリ
RAG_NATIVE_BINARY_ROOT|cbiwl|$RAG_NATIVE_STACK_ROOT/prebuilt-binaries|プレビルドバイナリのルート
RAG_NATIVE_BACKEND|cbiwl|auto|native バイナリ (whisper.cpp / llama.cpp) の計算バックエンド既定 (auto/cuda/hip/vulkan/openvino/cpu。WHISPER_CPP_BACKEND / LLAMA_CPP_BACKEND が優先)
RAG_NATIVE_PROBE|cbiwl|true|native バイナリを起動前に実プローブして使えるバックエンドを選ぶ (false で候補順のまま使う)
WHISPER_CPP_BIN|cbiwl|$RAG_NATIVE_BINARY_ROOT|whisper-cli の探索ルートまたはバイナリパス
WHISPER_CPP_MODEL|cbiw|$RAG_NATIVE_SOURCE_ROOT/whisper.cpp/models/ggml-large-v3-turbo.bin|Whisper モデルファイル
WHISPER_CPP_THREADS|cbiw|4|Whisper のスレッド数
WHISPER_CPP_MAX_LEN|cbiw|0|セグメント最大長 (0=無制限)
WHISPER_CPP_NO_GPU|cbiwl|false|true で Whisper を CPU 強制
WHISPER_CPP_BEAM_SIZE|cbiw|5|Whisper のビーム幅 (1=グリーディ。小さくすると出力が崩れやすい)
WHISPER_CPP_BACKEND|cbiwl|auto|whisper.cpp の計算バックエンド固定 (auto/cuda/hip/vulkan/openvino/cpu)
WHISPER_SERVICE_HOST|cbw|127.0.0.1|文字起こしサービス (rag-whisper) のバインドアドレス
AI_IMAGE_UPSCALE_MODEL_ID|cb|caidas/swin2SR-lightweight-x2-64|UIで既定選択されるアップスケールモデル (IDは歴史的なHF名の固定カタログ6種。実行は realesrgan-ncnn-vulkan に対応付け。Anime x4 は xinntao/RealESRGAN_x4plus_anime_6B)
AI_IMAGE_UPSCALE_BINARY|cb|/usr/local/lib/realesrgan-ncnn-vulkan/realesrgan-ncnn-vulkan|realesrgan バイナリのパス (root だけが書ける場所。データディレクトリの中は不可)
AI_IMAGE_UPSCALE_MODEL_DIR|cb|/usr/local/lib/realesrgan-ncnn-vulkan/models|realesrgan モデルディレクトリ (root だけが書ける場所。データディレクトリの中は不可)
AI_IMAGE_UPSCALE_TILE_SIZES|cb|128,96,64|アップスケールのタイルサイズ候補
AI_IMAGE_UPSCALE_DEVICE_POLICY|cb|auto|アップスケールのデバイス選択ポリシー
AI_IMAGE_UPSCALE_ALLOW_CPU_FALLBACK|cb|false|GPU不可時に CPU で実行するか
AI_IMAGE_UPSCALE_JOB_RETENTION_SECONDS|cb|86400|アップスケールジョブの保持秒数
AI_IMAGE_UPSCALE_MAX_WORKERS|cb|1|アップスケールの並列数
LLAMA_CPP_BIN|cbiwl|$RAG_NATIVE_BINARY_ROOT|llama.cpp バイナリの探索ルート
LLAMA_CPP_BACKEND|cbiwl|auto|llama.cpp の計算バックエンド固定 (auto/cuda/hip/vulkan/openvino/cpu)
AI_EMBEDDING_NATIVE_BIN|cbiwl||llama-embedding バイナリの明示パス (空=自動探索)
LLAMA_CPP_LIBRARY_PATH|cbiwl||llama.cpp 共有ライブラリの明示パス (空=自動)
LLAMA_CPP_EMBEDDING_SERVER_HOST|cb|127.0.0.1|埋め込みサーバのバインドアドレス
LLAMA_CPP_EMBEDDING_SERVER_PORT|cb|6900|埋め込みサーバのポート
LLAMA_CPP_EMBEDDING_SERVER_URL|cbiwl|http://${LLAMA_CPP_EMBEDDING_SERVER_HOST}:${LLAMA_CPP_EMBEDDING_SERVER_PORT}|バックエンドから見た埋め込みサーバURL
LLAMA_CPP_EMBEDDING_SERVER_API_KEY|cbi|!secret:36|埋め込みサーバ (llama-server) の APIキー (自動生成。埋め込みサーバには embedding.env の LLAMA_API_KEY で渡し、バックエンドと索引ワーカーが Bearer で付ける。/health と /v1/models だけはキー無しで通る)
AI_EMBEDDING_NATIVE_MODEL|cbi|!code|埋め込みモデル (ローカル bge-m3 があればそれ、無ければ HF 参照)
AI_EMBEDDING_NATIVE_THREADS|cbi|4|埋め込みサーバのスレッド数
AI_EMBEDDING_NATIVE_CONTEXT|cbi|8192|埋め込みのコンテキスト長
AI_EMBEDDING_NATIVE_BATCH|cbi|8192|埋め込みのバッチサイズ
AI_EMBEDDING_NATIVE_UBATCH|cbi|8192|埋め込みのマイクロバッチサイズ
AI_EMBEDDING_NATIVE_GPU_LAYERS|cbi|999|GPU に載せるレイヤ数 (999=全部)
AI_OCR_DEVICE|cba|auto|OCR (YomiToku) のデバイス (auto / cpu / cuda:<番号>)。auto は空きメモリの多い GPU、CUDA が無ければ CPU
AI_CHAT_PROVIDER|cb|ollama|旧: AI_ENDPOINTS の LLM 行に model が 1 つも無いときだけ読み、その値のサービスの先頭行をチャット既定 (chat_default) にして行を合成する。行に model を書いたら無視
AI_CAPTION_PROVIDER|cb|ollama|旧: 同上。その値のサービスの先頭行を RAG index (caption) にして行を合成する
AI_EMBEDDING_PROVIDER|cb|flagembedding|埋め込みのプロバイダ
AI_EMBEDDING_MODEL|cb|BAAI/bge-m3|埋め込みモデル名
AI_EMBEDDING_DEVICE|cb|auto|埋め込みのデバイス (auto/cuda/cpu)
AI_ENDPOINTS|cb||AIサービスのエンドポイント表 (JSON配列: service/url/group。LLM 行 (ollama/openai) は 1 行 1 モデルで model/label/caption/chat_default/id、openai 行は任意で api_key/temperature。service は ollama/openai/whisper/yomitoku/face/clip。空=OLLAMA_BASE_URL 等から同居構成を生成)
AI_VECTOR_SIZE|cbi|1024|埋め込みベクトルの次元数
AI_YTDLP_ALLOW_PRIVATE_URLS|cb|false|yt-dlp でプライベートURLを許可するか。true なら URL の検査と、yt-dlp の通信を公開の web (80/443) だけに絞る中継の両方を外す
AI_CHAT_TRACE_ENABLED|cb|false|AIチャットのトレースログを有効にするか (既定 off: 全イベントを書き出すため)
AI_CHAT_TRACE_LOG_PATH|cb|$RAG_CONTAINER_DATA_DIR/logs/ai_chat_trace.log|トレースログのパス (絶対パス)
AI_CHAT_TRACE_INCLUDE_TEXT|cb|false|トレースに本文を含めるか
AI_CHAT_TRACE_PREVIEW_CHARS|cb|240|トレースのプレビュー文字数
AI_CHAT_TRACE_MAX_BYTES|cb|16777216|トレースログをローテーションするサイズ (バイト。世代は1つ保持するので最大2倍。0=無効)
AI_OLLAMA_NUM_CTX|cb|auto|チャットのコンテキスト長 (auto=モデル自身の上限を見て MIN/MAX でクランプ)
AI_OLLAMA_NUM_CTX_MIN|cb|8192|コンテキスト長の下限
AI_OLLAMA_NUM_CTX_MAX|cb|32768|コンテキスト長の上限
AI_AGENT_MAX_STEPS|cb|40|エージェントが 1 応答で回すツール実行の最大ステップ数
AI_CHAT_HISTORY_MESSAGES|cb|40|1 ターンのプロンプトに積む過去メッセージの上限 (0=履歴なし)。実際に積むのは、窓の半分からシステムプロンプト・ツール定義・今回の発言を引いた残りに入る分
AI_CHAT_MAX_SESSIONS_PER_USER|cb|200|1 ユーザーが保持できる会話数 (超えた分は古い順に消える。ピン留めは対象外)
AI_CHAT_EMPTY_SESSION_TTL_SECS|cb|3600|1 度も発言のない会話を消すまでの秒数
AI_CHAT_LLM_TITLES|cb|false|会話の最初の回答のあと、同じモデルに 12 字以内のタイトルを付けさせる (失敗したら最初の発言から作った題のまま)
AI_SUBAGENT_MAX_STEPS|cb|12|サブエージェント (task ツール) 1 件が回せるツール実行の最大ステップ数
AI_GREP_TOOL_TIME_BUDGET_MS|cb|8000|AI チャットの grep_files が 1 回の走査に使える最大時間 (ミリ秒)。超えた分は「一部の結果」として返す
AI_CHAT_GPU_PRIORITY|cb|true|チャット中はインデックス処理より GPU をチャットへ優先的に割り当てる
AI_CHAT_GPU_PRIORITY_LINGER_SECONDS|cb|15|応答後も GPU 優先を保持する秒数
AI_CHAT_TYPING_STANDBY_SECONDS|cb|15|入力中にモデルを常駐させておく秒数
AI_CHAT_DIRECT_IMAGE_INPUT|cb|true|画像ファイルと動画のフレーム (video_frames) をテキスト化せず LLM 入力へ直接添付する
AI_CHAT_DIRECT_IMAGE_MAX_BYTES|cb|20971520|直接添付する画像の上限バイト数 (縮小したコピーの大きさ。元の画像はこの値と 64MB の大きい方まで読む)
AI_CHAT_TRANSCRIBE_MAX_SECONDS|cb|3600|チャットの media_transcript が Whisper でまとめて文字起こしする音声・動画の最大長 (秒)。これより長いものは区間ごとに起こす
AI_CHAT_VIDEO_FRAME_EDGE|cb|1024|video_frames がモデルに渡すフレームの長辺 (px)
AI_CHAT_VIDEO_FRAMES_MAX|cb|8|video_frames 1 回で取り出すフレームの最大枚数
AI_CHAT_MEDIA_ATTACHMENT_MAX_BYTES|cb|2147483648|チャットに添付できる音声・動画 1 件の上限バイト数
AI_YTDLP_MAX_FILE_MB|cb|2048|yt-dlp で取得するファイルの上限 (MB)
AI_READ_TOOL_MAX_FILE_BYTES|cb|16777216|読み取り系 AI ツールが 1 ファイルから読む上限バイト数
AI_EDIT_TOOL_MAX_FILE_BYTES|cb|2097152|編集系 AI ツールが 1 ファイルから読む上限バイト数
AI_EDIT_REQUIRE_READ|cb|true|AI が編集する前に同じファイルの read を必須にする
AI_EDIT_READ_RECORD_TTL_SECS|cb|21600|read 済み記録の有効秒数 (これを過ぎると読み直しが要る)
AI_PENDING_OPERATION_TTL_SECS|cb|21600|確認待ちの AI 操作を保持する秒数
AI_EDIT_BACKUP_ENABLED|cb|true|AI が書き換える前に元の内容をバックアップする
AI_EDIT_BACKUP_KEEP|cb|5|1 ファイルあたり保持するバックアップ世代数
AI_EDIT_BACKUP_MAX_FILE_BYTES|cb|104857600|バックアップを取る 1 ファイルの上限バイト数
AI_EDIT_BACKUP_MAX_TOTAL_BYTES|cb|536870912|バックアップ全体の上限バイト数
AI_EDIT_BACKUP_DIR|cb||バックアップの置き場 (空=データDir配下)
AI_MCP_ENABLED|cb|true|MCP ツール連携を有効にするか
AI_MCP_CONFIG_JSON|cb|{}|MCP サーバ定義 (JSON文字列)
AI_MCP_CONFIG_PATH|cb||MCP サーバ定義ファイルのパス
AI_MCP_ROOTS_JSON|cb||MCP roots 定義 (JSON)
AI_MCP_TOOL_CACHE_SECONDS|cb|60|MCP ツール一覧のキャッシュ秒数
AI_MCP_TIMEOUT_SECONDS|cb|20|MCP 呼び出しのタイムアウト秒
AI_PHOTO_INDEX_QUEUE|cb|tasks:photo_index|写真インデックスのキュー名
RAG_WORKER_ID|cbi||task_queue のリース所有者名 (空=rag-index-worker。1 バックエンドに複数のインデックスワーカーをぶら下げるときだけ変える)
SEARXNG_MCP_ENABLED|cb|true|SearXNG 検索ツールを有効にするか
SEARXNG_VERSION|c|2026.9.20-2e624bed4@sha256:76f9ec5b3832921c8734c06c34248c9538d94a6cae0cf5e579fa5b41c8479789|SearXNG のイメージのタグ (tag@sha256:ダイジェスト。docker.io/searxng/searxng: の後ろに付く)
SEARXNG_PORT|c|8080|SearXNG のポート
SEARXNG_BASE_URL|c|http://127.0.0.1:${SEARXNG_PORT}/|SearXNG が自認する公開URL
SEARXNG_URL|cb|http://127.0.0.1:${SEARXNG_PORT}|バックエンドから見た SearXNG のURL
SEARXNG_TIMEOUT_SECONDS|cb|20|SearXNG 検索のタイムアウト秒
SEARXNG_USER_AGENT|cb|rag-system-searxng-rust/1.0|SearXNG へ送る User-Agent
PHOTO_AI_DEVICE_POLICY|ca|auto|写真AI (face/clip) のデバイス選択ポリシー
PHOTO_IMAGE_EMBEDDING_MODEL|cba|google/siglip2-base-patch16-256|画像埋め込みモデル (検索と類似判定で共用。多言語。変えたら全件索引し直す)
PHOTO_IMAGE_EMBEDDING_TRUST_REMOTE_CODE|ca|false|画像埋め込みモデルの読み込みで trust_remote_code を許すか
PHOTO_SEARCH_CLIP_MIN_SCORE|cb|0.06|写真検索で画像ベクトルの「当たり」とみなす最小コサイン (下げると緩く、上げると厳しく)
PHOTO_SEARCH_CLIP_MIN_MEDIAN_RATIO|cb|1.5|写真検索で画像ベクトルの「当たり」とみなす、そのクエリ自身の中央値に対する倍率 (当たりの無いクエリを丸ごと落とす)
PHOTO_SEARCH_TEXT_MIN_SCORE|cb|0.52|写真検索でキャプション/OCR の「当たり」とみなす最小コサイン
RAG_SEARCH_MIN_DENSE_SCORE|cb|0.50|RAG 検索 (チャットの search_rag) でベクトルだけが見つけた hit を落とす最小コサイン (字句が一致する hit は対象外。0 で無効。下げると緩く、上げると厳しく)
PHOTO_FACE_DET_SIZE|ca|640|顔検出の入力解像度
PHOTO_VIDEO_MAX_FRAMES|cb|3|動画から解析する最大フレーム数
PHOTO_VIDEO_KEYFRAME_MAX_FPS|cb|2.0|動画の索引に使うキーフレームの上限レート (動画1秒あたりの枚数。0で無制限。尺に対する上限ではない)
AI_INDEX_REQUIRE_IDLE|cb|true|インデックスをアイドル時のみ実行するか
AI_INDEX_IDLE_GRACE_SECONDS|cb|30|アイドル判定の猶予秒
AI_INDEX_MAX_UNITS_PER_FILE|cb|2|1ファイルあたりの最大インデックスユニット数
AI_INDEX_MAX_IMAGE_PIXELS|cb|1572864|インデックス対象画像の最大ピクセル数
AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS|cb|60|動画インデックスのフレーム間隔秒 (シーン情報が無いときの既定。写真索引が済んでいればシーンから選ぶ)
AI_INDEX_VIDEO_MAX_CAPTION_FRAMES|cbi|12|1本の動画でビジョンモデルに説明させる最大フレーム数
AI_INDEX_BATCH_SIZE|cb|128|インデックスバッチのサイズ
AI_INDEX_REMOTE_CONFIG_REFRESH_SECONDS|cbi|30|インデックスワーカーがバックエンドから設定を取り直す間隔 (秒)
AI_DOCUMENT_PDFTOTEXT_TIMEOUT_SECONDS|cbi|60|pdftotext のタイムアウト秒
AI_DOCUMENT_SOFFICE_TIMEOUT_SECONDS|cbi|60|soffice (Office→PDF 変換) のタイムアウト秒
OLLAMA_VERSION|c||Ollama の版 (空=async-setup.sh に sha256 ごと固定した版。ほかの版を書くと止まる: 版を変えるときは PINNED_OLLAMA_VERSION と PINNED_OLLAMA_SHA256 を更新する)
OLLAMA_HOST|c|127.0.0.1:11434|Ollama サーバのバインド (host:port)
OLLAMA_MODELS|c|$RAG_CONTAINER_DATA_DIR/cache/ollama/models|Ollama モデルの保存先
OLLAMA_NO_CLOUD|c|1|Ollama のクラウド機能を無効化
OLLAMA_BASE_URL|cbi|http://127.0.0.1:11434|バックエンドから見た Ollama のURL
OLLAMA_CHAT_MODEL|cb|gemma4:e4b|旧: AI_ENDPOINTS の LLM 行に model が無いときだけ、ollama 行をこのモデルの行 (チャット既定 + RAG index) に合成するために読む
OLLAMA_VISION_MODEL|cb||旧: 同上。空ならチャットモデルが RAG index も兼ねて 1 行になる。別のモデルを書いたときだけ RAG index の行が分かれる
OPENAI_CHAT_MODEL|cb||旧: AI_ENDPOINTS の LLM 行に model が無いときだけ、openai 行をこのモデルの行に合成するために読む。今は行の model に書く
OPENAI_VISION_MODEL|cb||旧: 同上 (RAG index の行)
OPENAI_TEMPERATURE|cb|0.2|旧: 合成した openai 行の temperature。今は行の temperature に書く (空=送らない)
OPENAI_API_KEY|cbi||OpenAI 互換 API の鍵 (エンドポイント行の api_key が空の openai 行すべてに使う。ローカル llama-server だけなら不要)
INTERNAL_BACKEND_API_URL|cbai|http://127.0.0.1:${FS_API_PORT}/api/v1/internal|インデックスワーカーと AI ワーカーから見たバックエンド内部API
YOMITOKU_SERVICE_URL|cbi|http://127.0.0.1:8601|OCRサービスのURL (リモートノード可)
FACE_SERVICE_URL|cbi|http://127.0.0.1:8602|顔認識サービスのURL (リモートノード可)
CLIP_SERVICE_URL|cbi|http://127.0.0.1:8603|CLIPサービスのURL (リモートノード可)
WHISPER_SERVICE_URL|cbi|http://127.0.0.1:8604|文字起こしサービスのURL (リモートノード可)
SSSD_DOMAIN|c|authentik|sssd のドメイン名
SSSD_LDAP_URI|cb|ldap://127.0.0.1:389|SSSD と backend (WebDAV の認証) が接続する LDAP URI。ループバック以外は ldaps:// (平文の ldap:// はセットアップが止める)
SSSD_WAIT_TIMEOUT_SECONDS|c|900|sssd 起動待ちのタイムアウト秒
AUTHENTIK_BOOTSTRAP_PASSWORD|c|!secret:24|Authentik 初期管理者パスワード (自動生成)
AUTHENTIK_SECRET_KEY|c|!secret:60|Authentik のアプリ秘密鍵 (自動生成)
AUTHENTIK_PG_PASS|c|!secret:36|Authentik 用 PostgreSQL パスワード (自動生成)
OIDC_CLIENT_SECRET|c|!secret:36|OIDC クライアントシークレット (自動生成)
AUTHENTIK_LDAP_BIND_PASSWORD|c|!secret:24|LDAP バインドパスワード (自動生成)
FS_INTERNAL_API_TOKEN|cbi|!secret:36|内部API共有トークン (X-Internal-Token、自動生成)。uid を自由に選べる万能鍵なので、AI ノードには配らない
FS_AI_INTERNAL_API_TOKEN|cbaiw|!secret:36|AI ノード用の内部トークン (自動生成)。バックエンド側では /api/v1/internal/ai/worker-config だけに通り、uid を選べない。AI ノードにはこちらだけを配る
FS_INTERNAL_TOKEN_ALLOW_PROXIED|cb|false|true で X-Internal-Token をリバースプロキシ経由の要求でも受け付ける (既定 false: 公開経路からの uid 詐称を防ぐ)
FS_WOPI_TOKEN_SECRET|cb|!secret:36|WOPI トークン署名鍵 (自動生成)
FS_PROXY_SECRET|cb|!secret:36|Caddy がバックエンドへ中継する要求に付ける鍵 (X-Rag-Proxy、自動生成)。これを持つ要求だけ X-Forwarded-For を送信元として信じ、無認証の構成 (FS_AUTH_ENABLED=false) では、これを持つ要求だけを管理者として通す
FS_ALLOWED_HOSTS|cb||無認証の構成 (FS_AUTH_ENABLED=false) で受ける Host 名 (カンマ区切り)。APP_PUBLIC_URL のホスト・localhost・IP アドレスの直書きは指定しなくても受ける
FS_SHARE_COOKIE_SECRET|cb|!secret:36|共有/公開ページのパスワード Cookie 署名鍵 (自動生成。未設定だと再起動ごとに再入力)
FS_COOKIE_KEY|cb|!secret:64|セッション Cookie の暗号鍵 (自動生成。未設定だとバックエンド再起動ごとに全員ログアウト)
FS_SESSION_MAX_AGE_SECONDS|cb|604800|ログインセッションの有効期間 (秒)。超えると再ログイン
FS_ADMIN_SESSION_MAX_AGE_SECONDS|cb|3600|管理者セッションの有効期間 (秒)。短いほど IdP でのロール剥奪が早く反映される (通常セッション期間で上限クランプ)
FS_SESSION_GENERATION|cb||セッション世代文字列。値を変えると全ユーザーのセッションを一括失効できる
FS_WOPI_TOKEN_TTL_SECONDS|cb|28800|Collabora (WOPI) アクセストークンの有効期間 (秒)。編集セッション全体を覆う長さにする
FS_UPLOAD_SESSION_TTL_SECONDS|cb|86400|完了しないチャンクアップロードの一時ディレクトリを削除するまでの秒数
FS_UPLOAD_MAX_CHUNK_BYTES|cb|268435456|チャンクアップロード 1 チャンクの上限バイト数
FS_UPLOAD_MIN_FREE_BYTES|cb|1073741824|書き込み先のディスクに残す空きの下限バイト数 (アップロードを置くデータディレクトリのほか、チャットの音声・動画と添付を置くプールの ai-chat-uploads / ai-chat-attachments の下のディスクも別々に測る)。下回るアップロード・チャットの受け取りと、サーバー側のコピー・変換・高解像度化・yt-dlp・AI の編集前バックアップは 507 で断る (変換は実行中も見る)。0 で検査しない
FS_SHARE_UPLOAD_MAX_BYTES|cb|10737418240|書き込みを許した共有 1 つが受け取れる合計の上限バイト数。超えるアップロードは 507
FS_SHARE_UPLOAD_MAX_FILES|cb|10000|書き込みを許した共有 1 つが受け取れるファイル数の上限
FS_ARCHIVE_EXTRACT_MAX_BYTES|cb|268435456|アーカイブ内プレビューで展開する 1 エントリの上限バイト数 (zip bomb 対策)
FS_CONVERTER_TASKS_MAX|cb|2048|変換器 (ffmpeg・ImageMagick・exiftool など) をまとめて入れる cgroup のタスク数の上限 (pids.max)。乗っ取られた変換器がバックエンドの cgroup をタスクで埋めて、バックエンドがスレッドを作れなくなるのを防ぐ。rag-backend のユニットが cgroup を委譲しているとき (Delegate=yes) だけ効く。索引ワーカーと文字起こしサービスの変換 (rag-convert@) には 1 回ごとの上限として効く
FS_CONVERTER_MEMORY_MAX|cb|8G|変換器をまとめて入れる cgroup のメモリの上限 (memory.max)。数に K / M / G / T を付けるか max。FS_CONVERTER_TASKS_MAX と同じく、委譲しているときだけ効き、rag-convert@ には 1 回ごとの上限として効く
FS_HEAVY_READ_SLOTS|cb|4|1 要求で大きなメモリや CPU を使う処理 (アーカイブの一覧と中身の取り出し・SQLite のプレビュー・公開の写真共有の人物の集計・ROM の判定) を同時に走らせる数の上限。空かなければ 10 秒待って 503
FS_HEAVY_READ_PER_SOURCE|cb|2|重い読みの枠のうち、1 つの接続元 (IPv6 は /64) が同時に持てる数。公開共有を通る要求は、共有ごとにも (これより 1 つ多い数、ただし枠の全部は取らせない) 数える。超えた要求は、自分の持ち分が空くまで待ち、10 秒で 503
FS_ZIP_STREAM_SLOTS|cb|16|ZIP の流し出し (フォルダ・選択・アルバムの一括ダウンロード) を同時に走らせる数の上限。長く続くので重い読みの枠とは別に数え、1 つの接続元には 1/4、1 つの共有には 1/2 まで。空かなければ 10 秒待って 503
FS_STREAM_STALL_SECS|cb|120|流し出しの本体 (アーカイブの中身・ZIP) を相手が受け取らないまま待つ秒数の上限。超えたら接続を切って枠を返す。受け取っている相手は遅くても切らない
SEARXNG_SECRET|c|!secret:36|SearXNG のアプリ秘密鍵 (自動生成)

# --- 以下は生成ファイル内で専用ロジックが書き込む項目 (文書化のみ) ---
FS_COOKIE_SECURE|cb|!code|認証クッキーの Secure 属性 (空=APP_PUBLIC_URL が https なら true)
MALLOC_ARENA_MAX|x|2|ai-worker.env / backend.env 固定値: glibc malloc アリーナ数制限 (解放済みメモリを OS へ返すため。backend は画像デコード後の arena 残留 700MB を実測して追加)
FS_NO_AUTH_ALLOWED|x|!code|backend.env 導出値: 設定画面の認証のスイッチを無効にできる構成か。PUBLIC_BIND_ADDRESS がループバックか、ALLOW_NO_AUTH_REMOTE=true のときだけ true (設定画面では、認証を有効から無効へは切り替えられない)
FS_ENV_DEFAULTED|x|!code|backend.env 導出値: 運用者が書かず既定値で埋めた設定の名前 (空白区切り)。バックエンドは設定 DB に無い値だけをこれで埋め、管理画面で保存した値には重ねない
FS_OIDC_ISSUER_URL|x|!code|backend.env 導出値: AUTHENTIK_PUBLIC_URL から生成
FS_OIDC_CLIENT_ID|x|!code|backend.env 導出値: OIDC_CLIENT_ID の別名
FS_OIDC_CLIENT_SECRET|x|!code|backend.env 導出値: OIDC_CLIENT_SECRET の別名
FS_OIDC_REDIRECT_URL|x|!code|backend.env 導出値: APP_PUBLIC_URL/api/auth/callback
AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR|x|/run/rag-system/native-backends/llama|backend.env 固定値: llama バックエンド状態ディレクトリ
GGML_BACKEND_STATE_DIR|x|/run/rag-system/native-backends/llama|backend.env 固定値: ggml バックエンド状態ディレクトリ
WHISPER_CPP_BACKEND_STATE_DIR|x|/run/rag-system/native-backends/whisper|backend.env 固定値: whisper バックエンド状態ディレクトリ
TABLE
}

# 表のデフォルトを未設定の変数へ適用する (: "${VAR:=default}" と同じ意味論)。
# 秘密 (!secret) はここでは埋めない。コンテナに残した写しを読み戻せるのは
# コンテナを起こした後なので、resolve_setup_secrets が埋める (PA-166)。
apply_setting_defaults() {
  local name dests default desc
  while IFS='|' read -r name dests default desc; do
    [[ -z "$name" || "$name" == '#'* || "$dests" == *x* ]] && continue
    case "$default" in
      '!code'|'!secret:'*) continue ;;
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

# 秘密のうち、このノードの役割で持つもの (PA-162)。AI ノードが使うのは
# FS_AI_INTERNAL_API_TOKEN だけで、それもメインノードから写す (作らない)。
# ほかの秘密 (FS_INTERNAL_API_TOKEN は uid を選べる万能鍵、FS_COOKIE_KEY は
# セッションを作れる鍵) を AI ノードに置くと、1 台の侵害がメインノードの侵害になる。
role_secret_names() {
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    printf '%s\n' FS_AI_INTERNAL_API_TOKEN
  else
    settings_secret_names
  fi
}

# 秘密を自動生成するときのバイト数 (表の !secret:N の N)
settings_secret_length() {
  local want="$1" name dests default rest
  while IFS='|' read -r name dests default rest; do
    if [[ "$name" == "$want" && "$default" == '!secret:'* ]]; then
      printf '%s\n' "${default#*:}"
      return 0
    fi
  done < <(settings_table)
  return 1
}

gpu_attach_plan_from_setting() {
  python3 "$SCRIPT_DIR/scripts/setup/gpu_attach_plan.py" "$ENABLE_GPU"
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

  # mode=0666: the AI services, whisper and the embedding server run as the
  # rag-ai user (PA-178), and LXD creates /dev/dri/* as root:root 0660 by
  # default, which would leave Vulkan / VA-API on AMD and Intel to root only
  # (/dev/nvidia* is 0666 either way).
  if [[ -n "$device_id" ]]; then
    lxc config device add "$LXD_CONTAINER_NAME" "$device_name" gpu gputype=physical id="$device_id" mode=0666 >/dev/null
  else
    lxc config device add "$LXD_CONTAINER_NAME" "$device_name" gpu gputype=physical mode=0666 >/dev/null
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
  local container="$1" name="$2" listen_addr="$3" listen_port="$4" connect_port="$5" proxy_protocol="${6:-false}"
  lxc config device remove "$container" "$name" >/dev/null 2>&1 || true
  lxc config device add "$container" "$name" proxy \
    "listen=tcp:${listen_addr}:${listen_port}" \
    "connect=tcp:127.0.0.1:${connect_port}" \
    "proxy_protocol=${proxy_protocol}" >/dev/null
}

# dev の TOML 設定を作る: 本番の rag-deploy.toml (無ければテンプレート) を写し、
# dev 用の値を set_toml_keys.py で書く (ensure_config の .env 版と同じ値)。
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
  base_bind="${base_bind:-100.89.33.65}"
  dev_container="${DEV_LXD_CONTAINER_NAME:-rag-system-dev}"
  dev_bind="${DEV_PUBLIC_BIND_ADDRESS:-$base_bind}"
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
  if [[ ! -f "$CONFIG_FILE" ]]; then
    if [[ "$DEV_MODE" == "true" && "$CONFIG_FILE" == *.toml ]]; then
      create_dev_toml_config
    elif [[ "$DEV_MODE" == "true" ]]; then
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
    parsed="$(python3 "$SCRIPT_DIR/scripts/setup/load_toml_config.py" "$CONFIG_FILE" "$table_file")" \
      || { rm -f "$table_file"; die "TOML 設定の読み込みに失敗しました: $CONFIG_FILE"; }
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
  # (AI ノードでは build_backend が whisper_service と rag_convert_run だけを単体ビルドする)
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

# 秘密のホスト側の保存先: .env はファイル本体、.toml はサイドカー
# (TOML へ追記すると最後のセクションに紛れ込むため本体には書かない)
host_secrets_file() {
  if [[ "$CONFIG_FILE" == *.toml ]]; then
    printf '%s\n' "${CONFIG_FILE%.toml}.secrets.env"
  else
    printf '%s\n' "$CONFIG_FILE"
  fi
}

# 秘密のコンテナ側の写し (0600)。データと同じディスクに置くので、Authentik の
# PostgreSQL など、その秘密で作ったデータと一緒に残る (PA-166)。
container_secrets_file() {
  printf '%s/system/setup-secrets.env\n' "$RAG_CONTAINER_DATA_DIR"
}

# ホストの秘密ファイルの key の行を value にする (無ければ足す)。value が空なら行を消す。
set_host_secret() {
  local target="$1" key="$2" value="$3" tmp
  tmp="$(mktemp)"
  if [[ -f "$target" ]]; then
    awk -v key="$key" 'index($0, key "=") != 1 { print }' "$target" >"$tmp"
  elif [[ "$target" != "$CONFIG_FILE" ]]; then
    printf '# GENERATED by async-setup.sh -- %s 用の自動生成シークレット\n' "$CONFIG_FILE" >"$tmp"
  fi
  if [[ -n "$value" ]]; then
    printf '%s=%s\n' "$key" "$(shell_quote "$value")" >>"$tmp"
  fi
  chmod 600 "$tmp"
  mv "$tmp" "$target"
}

# コンテナの写しを「名前<TAB>base64」で出す。コンテナは信頼できないファイルを
# 解析するサービスが動くぶんホストより信用できないので、source はしない。
# 名前と base64 の形をした行だけを受け取り、使うのは表の秘密の名前だけ。
read_container_secret_copy() {
  local line name value
  lxc info "$LXD_CONTAINER_NAME" >/dev/null 2>&1 || return 0
  # `IFS='=' read` would drop a trailing "=" of the base64 padding.
  while IFS= read -r line; do
    name="${line%%=*}"
    value="${line#*=}"
    [[ "$name" =~ ^[A-Z][A-Z0-9_]*$ && "$value" =~ ^[A-Za-z0-9+/]+=*$ ]] || continue
    printf '%s\t%s\n' "$name" "$value"
  done < <(lxc exec -T "$LXD_CONTAINER_NAME" -- cat "$(container_secrets_file)" 2>/dev/null || true)
}

# rag-deploy.toml と rag-deploy.env が両方あるなら止める (PA-167)。TOML があれば .env は
# 読まれないので、.env で運用していたところに .toml を置くと、.env の RAG_DATA_DIR が
# 黙って消え、データのマウントが外れた。止める前に、.env にある自動生成の秘密を
# TOML のサイドカーへ移す (PA-166: .env を別名にした後も、同じ秘密で続けられる)。
check_single_config_format() {
  [[ "$CONFIG_FILE" == *.toml ]] || return 0
  local legacy="${CONFIG_FILE%.toml}.env" target name value moved=""
  [[ -f "$legacy" ]] || return 0
  target="$(host_secrets_file)"
  while read -r name; do
    if [[ -f "$target" ]] && grep -q "^${name}=." "$target"; then
      continue
    fi
    value="$(read_env_value "$legacy" "$name" 2>/dev/null || true)"
    [[ -n "$value" ]] || continue
    set_host_secret "$target" "$name" "$value"
    moved+="${moved:+ }$name"
  done < <(settings_secret_names)
  die "$CONFIG_FILE と $legacy が両方あります。$CONFIG_FILE が使われ、$legacy の設定 (RAG_DATA_DIR など) は読まれません。必要な設定を $CONFIG_FILE に移し、$legacy を別名 (例: $legacy.bak) にしてから再実行してください。${moved:+$legacy の自動生成の秘密 ($moved) は $target に移しました。}"
}

# 秘密をそろえる (PA-162・PA-166)。コンテナとデータのマウントの後に呼ぶ。
#  1. このノードの役割で持たない秘密は、書いてあっても使わない (空にする)。
#     ホストの秘密ファイルにあれば消し、設定ファイル本体にあれば警告する
#  2. 値が無いものは、コンテナの写し (前回のセットアップが残したもの) から読み戻す
#  3. それでも無いものだけを作る (AI ノードでは作らない: メインノードから写す)
#  4. 2〜3 で埋めたものをホストの秘密ファイルに書く (運用者が書いた値は触らない)
# .env から .toml に切り替えたときの秘密は check_single_config_format が移す。
# コンテナの写しは、コンテナ側のインストールスクリプトが毎回書き直す。
resolve_setup_secrets() {
  local target name value copy b64 length
  local -a keep=() filled=()
  target="$(host_secrets_file)"
  mapfile -t keep < <(role_secret_names)

  local keep_set=" ${keep[*]} "
  while read -r name; do
    [[ "$keep_set" == *" $name "* || -z "${!name:-}" ]] && continue
    if [[ -f "$target" ]] && grep -q "^${name}=" "$target"; then
      log "WARNING: RAG_NODE_ROLE=${RAG_NODE_ROLE} のノードは ${name} を持ちません。${target} から消します"
      set_host_secret "$target" "$name" ""
    else
      log "WARNING: RAG_NODE_ROLE=${RAG_NODE_ROLE} のノードは ${name} を持ちません。使わずに空にします ($CONFIG_FILE から消してください)"
    fi
    printf -v "$name" '%s' ""
  done < <(settings_secret_names)

  copy="$(read_container_secret_copy)"

  for name in "${keep[@]}"; do
    [[ -z "${!name:-}" ]] || continue
    b64="$(awk -F'\t' -v key="$name" '$1 == key { print $2; exit }' <<<"$copy")"
    if [[ -n "$b64" ]] && value="$(printf '%s' "$b64" | base64 -d 2>/dev/null)" && [[ -n "$value" ]]; then
      log "Read back $name from the container copy ($(container_secrets_file))"
    elif [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
      continue
    else
      length="$(settings_secret_length "$name")"
      value="$(rand_b64 "$length")"
    fi
    printf -v "$name" '%s' "$value"
    filled+=("$name")
  done

  if [[ "${RAG_NODE_ROLE:-full}" == "ai" && -z "${FS_AI_INTERNAL_API_TOKEN:-}" ]]; then
    die "RAG_NODE_ROLE=ai では FS_AI_INTERNAL_API_TOKEN が必須です。メインノードの <設定名>.secrets.env の値をこのノードの設定へコピーしてください"
  fi

  for name in "${filled[@]}"; do
    set_host_secret "$target" "$name" "${!name}"
  done
  [[ -f "$target" ]] && chmod 600 "$target" 2>/dev/null
  RAG_SECRET_NAMES="${keep[*]}"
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
  # 既存のデータのマウントを外す・差し替えるのは、明示したときだけ (PA-167)。
  # 設定から RAG_DATA_DIR が消えた (rag-deploy.env で運用中に rag-deploy.toml を
  # 置いた、など) だけで外すと、空のデータディレクトリで全サービスが作り直された。
  local existing_source existing_path
  existing_source="$(lxc config device get "$LXD_CONTAINER_NAME" rag-data source 2>/dev/null || true)"
  existing_path="$(lxc config device get "$LXD_CONTAINER_NAME" rag-data path 2>/dev/null || true)"

  if [[ "${RAG_DATA_DIR_HOST_MOUNT:-false}" != "true" ]]; then
    if [[ -n "$existing_source" ]]; then
      [[ "${ALLOW_DATA_MOUNT_CHANGE:-false}" == "true" ]] ||
        die "コンテナ $LXD_CONTAINER_NAME はホストの $existing_source をデータ ($existing_path) としてマウントしていますが、$CONFIG_FILE に RAG_DATA_DIR がありません。外すと、空のデータディレクトリで全サービスが作り直されます。続けるなら RAG_DATA_DIR = \"$existing_source\" を書いてください。本当に外すときだけ ALLOW_DATA_MOUNT_CHANGE = true"
      log "Removing host data mount (ALLOW_DATA_MOUNT_CHANGE=true); data will be kept inside LXD at $RAG_CONTAINER_DATA_DIR"
      lxc config device remove "$LXD_CONTAINER_NAME" rag-data >/dev/null
    fi
    return
  fi

  if ! mkdir -p "$RAG_DATA_DIR"; then
    die "Unable to create RAG_DATA_DIR '$RAG_DATA_DIR'. Create it manually and make it writable, for example: sudo mkdir -p '$RAG_DATA_DIR' && sudo chown \$(whoami) '$RAG_DATA_DIR'"
  fi
  local unsafe
  unsafe="$(data_dir_unsafe_ancestors "$RAG_DATA_DIR")"
  [[ -z "$unsafe" ]] ||
    die "RAG_DATA_DIR ($RAG_DATA_DIR) の上に、root と $(id -un) 以外も書けるディレクトリがあります。そこに書ける人は、データディレクトリを別の名前に移し、自分のディレクトリと差し替えられます。書き込みを絞る (例: sudo chmod go-w <ディレクトリ>) か持ち主を root にしてから、再実行してください:"$'\n'"$unsafe"

  local add_device=true
  if [[ -n "$existing_source" || -n "$existing_path" ]]; then
    if [[ "$existing_source" == "$RAG_DATA_DIR" && "$existing_path" == "$RAG_CONTAINER_DATA_DIR" ]]; then
      log "Using existing RAG data mount: $RAG_DATA_DIR -> $RAG_CONTAINER_DATA_DIR"
      add_device=false
    else
      [[ "${ALLOW_DATA_MOUNT_CHANGE:-false}" == "true" ]] ||
        die "コンテナ $LXD_CONTAINER_NAME のデータのマウントは $existing_source -> $existing_path ですが、設定は $RAG_DATA_DIR -> $RAG_CONTAINER_DATA_DIR です。差し替えるとサービスは新しいディレクトリのデータで動きます。設定の誤りなら直してください。本当に差し替えるときだけ ALLOW_DATA_MOUNT_CHANGE = true"
      log "Replacing existing RAG data mount (ALLOW_DATA_MOUNT_CHANGE=true): $existing_source -> $existing_path"
      lxc config device remove "$LXD_CONTAINER_NAME" rag-data >/dev/null
    fi
  fi

  if [[ "$add_device" == "true" ]]; then
    log "Mounting RAG data directory into LXD: $RAG_DATA_DIR -> $RAG_CONTAINER_DATA_DIR"
    if ! lxc config device add "$LXD_CONTAINER_NAME" rag-data disk "source=$RAG_DATA_DIR" "path=$RAG_CONTAINER_DATA_DIR" shift=true >/dev/null 2>&1; then
      log "idmapped data mount failed; retrying without shift=true"
      lxc config device add "$LXD_CONTAINER_NAME" rag-data disk "source=$RAG_DATA_DIR" "path=$RAG_CONTAINER_DATA_DIR" >/dev/null
    fi
  fi
  claim_data_mount_root
}

# The directories above RAG_DATA_DIR that someone other than root and the
# operator can write to, one per line (security-review-2026-10-06.md SR-41).
# Whoever can write to one of them can rename the data directory (or a
# directory above it) away and put one of their own in its place. Both the
# path as written and the path it resolves to (through symlinks) are walked.
data_dir_unsafe_ancestors() {
  local path="$1" me dir canonical owner_mode owner mode
  local -a dirs=()
  me="$(id -u)"
  canonical="$(realpath -e "$path")" || canonical="$path"
  for dir in "$path" "$canonical"; do
    while [[ "$dir" == /?* ]]; do
      dir="$(dirname "$dir")"
      dirs+=("$dir")
    done
  done
  for dir in "${dirs[@]}"; do
    if ! owner_mode="$(stat -L -c '%u %a' "$dir")"; then
      printf '  %s (stat できない)\n' "$dir"
      continue
    fi
    read -r owner mode <<<"$owner_mode"
    if [[ "$owner" != 0 && "$owner" != "$me" ]] || (( 8#$mode & 8#022 )); then
      printf '  %s (uid %s, mode %s)\n' "$dir" "$owner" "$mode"
    fi
  done | sort -u
}

# The data mount's top directory becomes the container root's (SR-41); the
# container install narrows its mode once the service users that need to pass
# through it exist (secure_data_mount_top). With shift=true (an idmapped mount)
# root inside can take it over from whoever owns it on the host. Without it,
# only a directory the host already gave to the container's root uid can be.
# Taking it over does not change the mode, so services running from the last
# setup keep working until then.
claim_data_mount_root() {
  lxc exec "$LXD_CONTAINER_NAME" -- chown 0:0 "$RAG_CONTAINER_DATA_DIR" && return 0
  local host_root
  host_root="$(lxc config get "$LXD_CONTAINER_NAME" volatile.idmap.current 2>/dev/null |
    python3 -c 'import json, sys; print(next(m["Hostid"] for m in json.load(sys.stdin) if m["Isuid"] and m["Nsid"] == 0))' 2>/dev/null)" ||
    host_root=1000000
  die "コンテナの root が $RAG_DATA_DIR を自分の物にできません (shift=true のマウントが使えず、ホストでの持ち主がコンテナの外の uid)。ホストで sudo chown $host_root:$host_root '$RAG_DATA_DIR' (コンテナの root のホストでの uid) としてから再実行してください"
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
    # コンテナ側の write_backend_env / write_ai_env / write_index_worker_env /
    # write_whisper_env / write_embedding_env が使う書き込みリスト
    # ([env] の名前は運用者が足したものなので、どの env ファイルにも書く)
    printf 'RAG_BACKEND_ENV_VARS=%q\n' "$(settings_for_dest b | tr '\n' ' ')${RAG_EXTRA_ENV_VARS:+ $RAG_EXTRA_ENV_VARS}"
    printf 'RAG_DEFAULTED_SETTINGS=%q\n' "${RAG_DEFAULTED_SETTINGS:-}"
    printf 'RAG_NO_AUTH_ALLOWED=%q\n' "${RAG_NO_AUTH_ALLOWED:-false}"
    printf 'RAG_AI_ENV_VARS=%q\n' "$(settings_for_dest a | tr '\n' ' ')${RAG_EXTRA_ENV_VARS:+ $RAG_EXTRA_ENV_VARS}"
    printf 'RAG_INDEX_ENV_VARS=%q\n' "$(settings_for_dest i | tr '\n' ' ')${RAG_EXTRA_ENV_VARS:+ $RAG_EXTRA_ENV_VARS}"
    printf 'RAG_WHISPER_ENV_VARS=%q\n' "$(settings_for_dest w | tr '\n' ' ')${RAG_EXTRA_ENV_VARS:+ $RAG_EXTRA_ENV_VARS}"
    printf 'RAG_EMBEDDING_ENV_VARS=%q\n' "$(settings_for_dest l | tr '\n' ' ')${RAG_EXTRA_ENV_VARS:+ $RAG_EXTRA_ENV_VARS}"
    # コンテナ側に秘密の写しを残す名前 (write_setup_secrets_copy。PA-166)
    printf 'RAG_SECRET_NAMES=%q\n' "${RAG_SECRET_NAMES:-}"
  } >"$envfile"

  write_container_install_script "$install_script"

  lxc file push "$envfile" "$LXD_CONTAINER_NAME/root/rag-dev.env"
  lxc file push "$install_script" "$LXD_CONTAINER_NAME/root/rag-container-install.sh"
  lxc exec "$LXD_CONTAINER_NAME" -- rm -f /root/rag-system.tar.gz /root/rag-system.tar.gz.uploading
  rm -rf "$tmpdir"
}

# The directories at the top of the repository that start with a dot and that
# git does not track (.claude/ with its worktrees, .pytest_cache, an editor's
# directory, ...): what a person or a tool left in the working tree, which the
# name table of the archive cannot list. .claude/worktrees/ (an older copy of
# the tree, 100 MB) and .claude/settings.local.json reached the container's
# /opt/rag-system 0644 that way (security-review-2026-10-10.md SD-95). The ones
# git tracks (.github) stay. Without git (a copy of the tree with no .git),
# .github is the one that stays. One name a line.
payload_untracked_hidden_dirs() {
  local root="$1" entry name tracked
  tracked="$(git -C "$root" ls-files 2>/dev/null | sed -n 's|^\(\.[^/]*\)/.*|\1|p' | sort -u)" || tracked=""
  if ! git -C "$root" rev-parse --git-dir >/dev/null 2>&1; then
    tracked=".github"
  fi
  for entry in "$root"/.[!.]* "$root"/..?*; do
    [[ -d "$entry" || -L "$entry" ]] || continue
    name="${entry##*/}"
    if grep -qxF -- "$name" <<<"$tracked"; then
      continue
    fi
    printf '%s\n' "$name"
  done
}

build_and_push_payload_archive() {
  local tmpdir archive
  tmpdir="$(mktemp -d)"
  archive="$tmpdir/rag-system.tar.gz"

  log "Packing repository without host directory mounts"
  # Skip local scratch, test, and build artifacts that are not needed inside LXD.
  # apps/mobile-app is the Flutter client; it is built on dev machines, never
  # inside LXD, so it never needs to reach the container.
  # The config files and their generated secrets stay on the host too: the
  # container gets the values through /root/rag-dev.env, and an unpacked copy
  # kept the host user's uid, i.e. a user inside the container (PA-179).
  # The entries are recorded as root's; unpack_repo also refuses the owners
  # (--no-same-owner), so an older archive cannot bring them back (SR-82).
  # Every settings file at the top goes too, whatever its name: another one
  # beside the one in use (one for production, one for dev) reached
  # /opt/rag-system 0644 with its keys (security-review-2026-10-07.md SC-78).
  # Anchored and not across '/', so a Cargo.toml below stays.
  local config_name="${CONFIG_FILE##*/}"
  # The hidden directories git does not track, at the top only, go after
  # --anchored.
  local -a hidden_excludes=()
  local hidden_name
  while IFS= read -r hidden_name; do
    [[ -n "$hidden_name" ]] && hidden_excludes+=("--exclude=./$hidden_name")
  done < <(payload_untracked_hidden_dirs "$SCRIPT_DIR")
  tar -C "$SCRIPT_DIR" \
    --exclude='rag-*.toml' \
    --exclude='rag-*.env*' \
    --exclude='*.secrets.env' \
    --exclude="$config_name" \
    --exclude="${config_name%.toml}.secrets.env" \
    --exclude='apps/mobile-app' \
    --exclude='*/.git' \
    --exclude='*/.code' \
    --exclude='*/.agent' \
    --exclude='*/.claude' \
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
    --exclude='setup-run*.log' \
    --exclude='setup-*.log' \
    --exclude='参考資料' \
    --anchored --no-wildcards-match-slash \
    --exclude='./*.toml' \
    --exclude='./*.toml.*' \
    --exclude='./*.env' \
    --exclude='./*.env.*' \
    "${hidden_excludes[@]}" \
    --owner=0 --group=0 --numeric-owner \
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

# The signing keys of the apt repositories the setup adds are checked against
# their primary key fingerprints (security-review-2026-10-06.md SR-80; Caddy's
# since PA-164). The file must hold that key and no other, since apt trusts
# every key in a signed-by keyring. A keyring an earlier setup installed is
# checked again too. To check a fingerprint again, see docs/setup.md
# (固定した版とハッシュの更新).
APT_FAST_REPO_KEY_FINGERPRINT=BC5934FD3DEBD4DAEA544F791E2824A7F22B44BD
DOCKER_REPO_KEY_FINGERPRINT=9DC858229FC7DD38854AE2D88D81803C0EBFCD88

# The primary key fingerprints in an OpenPGP key file (armored or not), one
# per line.
key_file_fingerprints() {
  gpg --show-keys --with-colons "$1" 2>/dev/null |
    awk -F: '$1 == "pub" { want = 1; next } $1 == "fpr" && want { print $10; want = 0 }'
}

key_file_is() {
  [[ "$(key_file_fingerprints "$1" | tr '\n' ' ')" == "$2 " ]]
}

# Fetch a repository's signing key, check it and install it at $3: as it came
# (armored) when the name ends in .asc, as a binary keyring otherwise.
install_apt_key() {
  local url="$1" fingerprint="$2" keyring="$3" what="$4" tmp found
  tmp="$(mktemp -d)"
  if ! curl -fsSL "$url" -o "$tmp/key"; then
    rm -rf "$tmp"
    die "$what のリポジトリの鍵を取得できません ($url)"
  fi
  if ! key_file_is "$tmp/key" "$fingerprint"; then
    found="$(key_file_fingerprints "$tmp/key" | tr '\n' ' ')"
    rm -rf "$tmp"
    die "$what のリポジトリの鍵の指紋が固定値 ($fingerprint) と違います (読めた鍵: ${found:-なし})"
  fi
  install -m 0755 -d /etc/apt/keyrings
  if [[ "$keyring" == *.asc ]]; then
    install -m 0644 "$tmp/key" "$keyring"
  else
    gpg --dearmor <"$tmp/key" >"$tmp/key.gpg"
    install -m 0644 "$tmp/key.gpg" "$keyring"
  fi
  rm -rf "$tmp"
}

check_installed_apt_key() {
  local keyring="$1" fingerprint="$2" what="$3"
  [[ -e "$keyring" ]] || return 0
  key_file_is "$keyring" "$fingerprint" ||
    die "$keyring ($what) の鍵の指紋が固定値 ($fingerprint) と違います (読めた鍵: $(key_file_fingerprints "$keyring" | tr '\n' ' '))。鍵の出所を確かめ、違えば消してから再実行してください"
}

ensure_apt_fast() {
  if command -v apt-fast >/dev/null 2>&1; then
    check_installed_apt_key /etc/apt/keyrings/apt-fast.gpg "$APT_FAST_REPO_KEY_FINGERPRINT" apt-fast
    return 0
  fi

  log "Bootstrapping apt-fast from the official PPA"
  if ! command -v curl >/dev/null 2>&1 || ! command -v gpg >/dev/null 2>&1; then
    log "Installing bootstrap packages required for apt-fast"
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl gnupg lsb-release
  fi

  install_apt_key "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0x${APT_FAST_REPO_KEY_FINGERPRINT}" \
    "$APT_FAST_REPO_KEY_FINGERPRINT" /etc/apt/keyrings/apt-fast.gpg apt-fast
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
  # The setup writes its own Caddyfile / sssd.conf / smb.conf / policy.xml; on
  # an upgrade keep them instead of stopping at dpkg's conffile prompt (the
  # Caddy package from Caddy's repository replaces Ubuntu's, PA-164).
  local -a keep_config=(-o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
  if command -v apt-fast >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-fast install -y "${keep_config[@]}" "$@"
  else
    DEBIAN_FRONTEND=noninteractive apt-get install -y "${keep_config[@]}" "$@"
  fi
}

# Caddy comes from Caddy's own apt repository (PA-164): Ubuntu 26.04 ships
# 2.6.2, which has no proxy_protocol listener wrapper (2.7+), and without it
# Caddy cannot learn the real client address behind the LXD proxy device. The
# signing key is checked against its primary key fingerprint.
CADDY_REPO_KEY_FINGERPRINT=65760C51EDEA2017CEA2CA15155B6D79CA56EA34

ensure_caddy_repo() {
  local keyring=/etc/apt/keyrings/caddy-stable.gpg list=/etc/apt/sources.list.d/caddy-stable.list
  if [[ -s "$keyring" && -f "$list" ]]; then
    check_installed_apt_key "$keyring" "$CADDY_REPO_KEY_FINGERPRINT" Caddy
    return 0
  fi
  log "Adding Caddy's apt repository"
  install_apt_key https://dl.cloudsmith.io/public/caddy/stable/gpg.key "$CADDY_REPO_KEY_FINGERPRINT" "$keyring" Caddy
  printf 'deb [signed-by=%s] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main\n' "$keyring" >"$list"
}

install_base_packages() {
  log "Installing base packages with apt-fast"
  ensure_apt_fast || true
  ensure_caddy_repo
  apt_fast_update
  apt_fast_install \
    ca-certificates curl gnupg lsb-release jq python3 python3-venv python3-pip python3-requests \
    nodejs npm \
    build-essential pkg-config cmake ninja-build python3-dev libssl-dev libxml2-dev libxslt1-dev zlib1g-dev git \
    ffmpeg exiftool imagemagick librsvg2-bin heif-thumbnailer libjxr-tools libheif-plugin-libde265 poppler-utils libreoffice unoconv \
    va-driver-all vainfo \
    fuse3 sssd sssd-ldap ldap-utils caddy tmux samba acl zstd nftables \
    libgl1 libglib2.0-0 libvulkan1 libvulkan-dev mesa-vulkan-drivers vulkan-tools glslc spirv-headers libgomp1 tzdata
}

# ImageMagick のポリシー (PA-154)。サムネイル・プレビュー・高解像度化は、利用者が
# アップロードしたファイルを root の ImageMagick に渡す。パッケージの既定はコーダを
# 何も絞らないので、拡張子が .heic でも中身が SVG なら SVG として描かれ、
# <image href="text:/root/..."> で root だけが読めるファイルの文字がサムネイルに
# 描き込まれた。コーダは既定で全部切り、呼び手が読む形式と、出力の PNG / WebP だけを
# 許す。SVG は ImageMagick の中で MVG を通るので、TEXT・MSL・MVG と一緒に切る
# (SVG は rsvg-convert が標準入力から描く)。呼び手は入力に形式を明示する
# (common/imagemagick.rs。その表がここで読める形式に入っていることをテストが見る)。
write_imagemagick_policy() {
  local dir
  for dir in /etc/ImageMagick-7 /etc/ImageMagick-6; do
    [[ -d "$dir" ]] || continue
    log "Writing the ImageMagick security policy ($dir/policy.xml)"
    cat >"$dir/policy.xml" <<'POLICY'
<policymap>
  <policy domain="Undefined" rights="none"/>
  <!-- Resource limits (the packaged values, plus a time limit). -->
  <policy domain="resource" name="memory" value="1024MiB"/>
  <policy domain="resource" name="map" value="2048MiB"/>
  <policy domain="resource" name="area" value="256MP"/>
  <policy domain="resource" name="disk" value="2GiB"/>
  <policy domain="resource" name="width" value="32KP"/>
  <policy domain="resource" name="height" value="32KP"/>
  <policy domain="resource" name="time" value="120"/>
  <policy domain="resource" name="list-length" value="1024"/>
  <!-- No indirect reads (@file) and no network. -->
  <policy domain="path" rights="none" pattern="@*"/>
  <policy domain="delegate" rights="none" pattern="{URL,HTTP,HTTPS,FTP}"/>
  <!-- Every coder is off unless listed: only what the thumbnail, preview and
       upscale code reads, plus PNG / WebP for their output. -->
  <policy domain="coder" rights="none" pattern="*"/>
  <policy domain="coder" rights="read|write" pattern="{PNG,PNG8,PNG24,PNG32,PNG48,PNG64,PNG00,WEBP}"/>
  <policy domain="coder" rights="read" pattern="{JPEG,JPG,JPE,JFIF,PJPEG,GIF,GIF87,BMP,BMP2,BMP3,DIB,ICO,ICON,CUR,TIFF,TIF,TIFF64,PTIF,HEIC,HEIF,AVIF,JXL,JP2,J2C,J2K,JPC,JPT,JPM,PSD,PSB,XCF,XPM,PM,XBM,PNM,PBM,PGM,PPM,PAM,PFM,EXR,DDS,DXT1,DXT5,TGA,ICB,VDA,VST,HDR,DNG,ARW,CR2,CR3,NEF,ORF,RAF,RW2}"/>
  <!-- Named again so that widening the list above cannot turn them back on:
       they read other files or run scripts (SVG goes through MVG here), and
       PostScript and its kin run Ghostscript in this root process
       (security-review-2026-10-06.md SR-29). -->
  <policy domain="coder" rights="none" pattern="{TEXT,TXT,MSL,MVG,MSVG,SVG,SVGZ,EPHEMERAL,URL,HTTP,HTTPS,FTP,INLINE,MPC,MIFF,CACHE,PDF,XPS}"/>
  <policy domain="coder" rights="none" pattern="{PS,PS2,PS3,EPS,EPI,EPSF,EPSI,EPT,EPT2,EPT3,EPDF,PDFA,AI}"/>
</policymap>
POLICY
  done
}

# yt-dlp は apt ではなく pip で専用 venv に入れる (apt 版はディストリのリリースに
# 追従するだけで、YouTube 側の仕様変更に間に合わない)。backend (root) は PATH 上の
# `yt-dlp` を起動するので、venv の実体を /usr/local/bin にシンボリックリンクする。
# 版は scripts/setup/yt-dlp-requirements.txt (pip-compile で作る) に依存まで固定し、
# --require-hashes で入れる (security-review-2026-10-06.md SR-80)。前は毎日 04:00 の
# タイマーが版もハッシュも固定せずに PyPI から上げ、それを root のバックエンドが
# 実行した。版を上げるのは docs/setup.md の「固定した版とハッシュの更新」の手順で、
# 次のセットアップが venv を作り直す。sdist は入れない (ビルドに要るものは
# ハッシュで固定できない)。
YTDLP_VENV_DIR=/var/lib/rag-system/yt-dlp-venv
YTDLP_UPDATE_UNIT=rag-ytdlp-update
YTDLP_REQUIREMENTS=/opt/rag-system/scripts/setup/yt-dlp-requirements.txt

install_yt_dlp() {
  log "Installing yt-dlp into dedicated venv via pip ($YTDLP_VENV_DIR)"

  # 旧手順で入った apt 版が残っていると /usr/bin/yt-dlp が混乱の元になるので外す。
  if dpkg -s yt-dlp >/dev/null 2>&1; then
    log "Removing apt-installed yt-dlp (replaced by pip venv)"
    DEBIAN_FRONTEND=noninteractive apt-get remove -y yt-dlp >/dev/null 2>&1 || true
  fi
  # 版を固定しない毎日の更新 (SR-80 より前のセットアップが置いたもの) は外す。
  if [[ -e "/etc/systemd/system/${YTDLP_UPDATE_UNIT}.timer" || -e "/etc/systemd/system/${YTDLP_UPDATE_UNIT}.service" ]]; then
    log "Removing the unpinned daily yt-dlp update (${YTDLP_UPDATE_UNIT}.timer)"
    systemctl disable --now "${YTDLP_UPDATE_UNIT}.timer" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/${YTDLP_UPDATE_UNIT}.timer" "/etc/systemd/system/${YTDLP_UPDATE_UNIT}.service"
    systemctl daemon-reload
  fi

  [[ -f "$YTDLP_REQUIREMENTS" ]] || die "$YTDLP_REQUIREMENTS がありません (リポジトリの展開の後に呼ぶ)"
  # 固定した一覧か Python が変わったときだけ venv を作り直す。古い venv に残った
  # 固定の外のもの (前の手順の pip install -U pip wheel setuptools など) も消える。
  local stamp="$YTDLP_VENV_DIR/.rag-requirements" want
  want="$(sha256sum "$YTDLP_REQUIREMENTS" | awk '{print $1}') $(python3 -c 'import sys; print(sys.version.split()[0])')"
  if [[ -x "$YTDLP_VENV_DIR/bin/yt-dlp" && "$(cat "$stamp" 2>/dev/null)" == "$want" ]]; then
    log "yt-dlp $("$YTDLP_VENV_DIR/bin/yt-dlp" --version 2>/dev/null || echo unknown) already matches $YTDLP_REQUIREMENTS"
  else
    rm -rf "$YTDLP_VENV_DIR"
    python3 -m venv "$YTDLP_VENV_DIR"
    "$YTDLP_VENV_DIR/bin/python" -m pip install --quiet --no-cache-dir \
      --require-hashes --only-binary :all: -r "$YTDLP_REQUIREMENTS" ||
      die "yt-dlp を固定したハッシュで入れられません ($YTDLP_REQUIREMENTS)"
    printf '%s\n' "$want" >"$stamp"
  fi
  ln -snf "$YTDLP_VENV_DIR/bin/yt-dlp" /usr/local/bin/yt-dlp
  log "yt-dlp $("$YTDLP_VENV_DIR/bin/yt-dlp" --version 2>/dev/null || echo unknown) installed"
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
    check_installed_apt_key /etc/apt/keyrings/docker.asc "$DOCKER_REPO_KEY_FINGERPRINT" Docker
    return
  fi
  log "Installing Docker Engine from official apt repository with apt-fast"
  install_apt_key https://download.docker.com/linux/ubuntu/gpg "$DOCKER_REPO_KEY_FINGERPRINT" /etc/apt/keyrings/docker.asc Docker
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt_fast_update
  apt_fast_install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
}

# Cargo.toml の rust-version: ロックした依存が求める最も古い rustc
required_rust_version() {
  sed -n 's/^rust-version *= *"\([0-9.]*\)".*/\1/p' /opt/rag-system/apps/backend-rs/Cargo.toml | head -1
}

# The first rustup comes from rustup-init of a fixed version, checked against
# its sha256 (security-review-2026-10-06.md SR-80), instead of piping
# sh.rustup.rs into sh as root. rustup then fetches the toolchain itself and
# checks each component against the sha256 in the channel's manifest. To move
# to another version: docs/setup.md (固定した版とハッシュの更新).
RUSTUP_INIT_VERSION=1.29.1
declare -A RUSTUP_INIT_SHA256=(
  [x86_64-unknown-linux-gnu]=dda7234360b7f578ca8b0ddcb80145646fa61a67c1720a5abc7051b35c9fcb71
  [aarch64-unknown-linux-gnu]=15f6e4ce9f583b929c996c91562bad6d4454f3281de858b02cdfdef615fac433
)

install_rustup() {
  local target tmp
  case "$(uname -m)" in
    x86_64) target=x86_64-unknown-linux-gnu ;;
    aarch64|arm64) target=aarch64-unknown-linux-gnu ;;
    *) die "rustup-init の対応していないアーキテクチャです: $(uname -m)" ;;
  esac
  tmp="$(mktemp -d)"
  if ! curl --proto '=https' --tlsv1.2 -fsSL -o "$tmp/rustup-init" \
    "https://static.rust-lang.org/rustup/archive/${RUSTUP_INIT_VERSION}/${target}/rustup-init"; then
    rm -rf "$tmp"
    die "rustup-init を取得できません"
  fi
  if ! printf '%s  %s\n' "${RUSTUP_INIT_SHA256[$target]}" "$tmp/rustup-init" | sha256sum --check --quiet --status -; then
    rm -rf "$tmp"
    die "rustup-init ($RUSTUP_INIT_VERSION, $target) の sha256 が固定値と一致しません"
  fi
  chmod 0700 "$tmp/rustup-init"
  # The same arguments sh.rustup.rs passed on (it only downloads rustup-init).
  "$tmp/rustup-init" -y || { rm -rf "$tmp"; die "rustup-init が失敗しました"; }
  rm -rf "$tmp"
}

install_rust() {
  if ! command -v cargo >/dev/null 2>&1 && [[ -f "$HOME/.cargo/env" ]]; then
    # shellcheck disable=SC1091
    source "$HOME/.cargo/env"
  fi
  if command -v cargo >/dev/null 2>&1; then
    # 既にある toolchain も、rustup で入れたものは上げる (PA-314)。最初のセットアップの
    # ときの stable のままだと、依存の rust-version が上がった後の再セットアップで、
    # 依存の側から出る分かりにくいエラーでビルドが止まった。
    if command -v rustup >/dev/null 2>&1; then
      log "Updating the Rust toolchain (rustup update stable)"
      rustup update stable || log "WARNING: rustup update stable failed; checking the installed rustc"
    fi
  else
    log "Installing latest Rust toolchain"
    install_rustup
    # shellcheck disable=SC1091
    source "$HOME/.cargo/env"
  fi
  # 足りない toolchain では、ビルドを始める前にここで止める
  local want have
  want="$(required_rust_version)"
  have="$(rustc --version 2>/dev/null | awk '{print $2}')"
  if [[ -n "$want" && "$(printf '%s\n%s\n' "$want" "${have:-0}" | sort -V | head -1)" != "$want" ]]; then
    die "rustc ${have:-(なし)} は古すぎます (apps/backend-rs/Cargo.toml の rust-version は $want)。rustup の toolchain なら rustup update stable (既定を古い版に固定していれば rustup default stable)、apt の cargo なら外して rustup で入れ直してください"
  fi
}

frontend_pnpm_version() {
  python3 /opt/rag-system/scripts/setup/frontend_pnpm_version.py "$@"
}

# pnpm from its tarball, checked against the sha512 in package.json's
# packageManager before npm installs it: `npm install -g pnpm@<version>` took
# whatever the registry (or the way to it) gave (security-review-2026-10-07.md
# SC-72). The configure_dev_runtime heredoc does the same.
install_pinned_pnpm() {
  local version sha512 dir tarball
  version="$(frontend_pnpm_version)"
  sha512="$(frontend_pnpm_version --sha512)"
  dir="$(mktemp -d)"
  (cd "$dir" && npm pack --silent "pnpm@${version}" >/dev/null)
  tarball="$dir/pnpm-${version}.tgz"
  if [[ ! -f "$tarball" || "$(sha512sum "$tarball" | awk '{print $1}')" != "$sha512" ]]; then
    rm -rf "$dir"
    die "pnpm ${version} の tarball の sha512 が package.json の packageManager と合いません"
  fi
  npm install -g "$tarball"
  rm -rf "$dir"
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
    install_pinned_pnpm
  fi
}

# Build outputs and state live outside the source tree (PA-168): the tree is
# replaced on every setup, and with it the cargo target, the ai-worker venv and
# the frontend build used to go, so every setup rebuilt everything while the
# services and the site had nothing to run from.
RAG_STATE_DIR=/var/lib/rag-system
BACKEND_TARGET_DIR=$RAG_STATE_DIR/backend-target
AI_WORKER_VENV=$RAG_STATE_DIR/ai-worker-venv
AI_WORKER_RUNTIME_DIR=$RAG_STATE_DIR/ai-worker-runtime
FRONTEND_STATE_DIR=$RAG_STATE_DIR/frontend

wait_for_repo_archive() {
  while [[ ! -s /root/rag-system.tar.gz ]]; do
    sleep 1
  done
}

# Unpack into a staging tree and swap it in (PA-168). Running services keep the
# old tree's files open until they restart, and their binaries, venv and the
# published frontend are outside the tree, so nothing they use disappears.
unpack_repo() {
  log "Waiting for repository archive"
  wait_for_repo_archive
  mkdir -p /var/lib/rag-system/files "$FS_MOUNT_POINT" /etc/rag-system
  # A dev setup removes its host source mount before this point; swapping a
  # tree that is still the host's repository would delete the repository.
  if mountpoint -q /opt/rag-system; then
    die "/opt/rag-system is a mount point (the dev source mount?); not replacing it"
  fi
  local archive=/root/rag-system.tar.gz staging=/opt/rag-system.unpack previous=/opt/rag-system.previous
  # The tree holds what root builds and runs (the backend's sources, the AI
  # worker, the support services' compose file), so it belongs to root. GNU tar
  # run by root restores the archive's owners by default, and the archive
  # carries the host user's uid, which inside the container is a user of its
  # own (ubuntu, uid 1000) that could then rewrite the tree
  # (security-review-2026-10-06.md SR-82). The modes go through umask 022 as
  # well, so nothing in the tree is writable by group or others.
  local -a untar=(tar --no-same-owner --no-same-permissions -xzf "$archive" -C "$staging")
  local saved_umask
  saved_umask="$(umask)"
  umask 022
  rm -rf "$staging" "$previous"
  mkdir -p "$staging"
  # native-stack (about 9 GB) is unpacked again only when its manifest
  # changed; otherwise the current copy moves into the new tree, so the swap
  # does not need the disk twice.
  if [[ -d /opt/rag-system/native-stack ]] &&
    "${untar[@]}" ./native-stack.manifest.json 2>/dev/null &&
    cmp -s "$staging/native-stack.manifest.json" /opt/rag-system/native-stack.manifest.json; then
    log "Unpacking application into $staging (native-stack unchanged, kept)"
    "${untar[@]}" --exclude=./native-stack
    mv /opt/rag-system/native-stack "$staging/native-stack"
    # A copy unpacked before SR-82 still has the host user's uid.
    find "$staging/native-stack" \( ! -uid 0 -o ! -gid 0 \) -exec chown -h 0:0 {} +
  else
    log "Unpacking application into $staging"
    "${untar[@]}"
  fi
  umask "$saved_umask"
  if [[ -e /opt/rag-system ]]; then
    mv /opt/rag-system "$previous"
  fi
  mv "$staging" /opt/rag-system
  rm -rf "$previous"
}

# The data directory holds every user's files, metadata.db (names, owners,
# ACLs, share tokens), the settings DB (OIDC and API keys, Drive credentials)
# and Qdrant's data. The backend runs as root with UMask=0077, so what it
# creates now is 0600 / 0700; what an earlier backend made with the default
# umask is 0644 / 0755, and for that only the directories decide who may read
# it (security-review-2026-10-06.md SR-16). They are root's and 0700, and an
# earlier setup's 0755 ones are narrowed here as well. The processes that run
# as other users reach what they need another way: Docker's services get their
# directories as bind mounts, the rag-ai / rag-index units get theirs bound
# into an otherwise empty data directory (ai_unit_sandbox_lines), and ollama
# walks cache/ to its models. tmp/ and logs/ hold those units' directories, so
# they are narrowed only after the units are rewritten (secure_data_work_dirs).
prepare_data_dirs() {
  local dir="$RAG_CONTAINER_DATA_DIR" sub
  log "Preparing persistent data directories under $dir"
  mkdir -p \
    "$dir/search/searxng/core-data" \
    "$dir/search/searxng/valkey-data" \
    "$dir/identity/postgresql" \
    "$dir/identity/data" \
    "$dir/identity/certs" \
    "$dir/identity/templates" \
    "$dir/cache/ollama/models"
  for sub in files metadata system qdrant search identity tmp/uploads; do
    install -d -o root -g root -m 0700 "$dir/$sub"
  done
  # The databases themselves too, with their -wal / -shm (and the files the
  # backend keeps beside the settings DB). Not the blobs under files/: there
  # can be millions, and the directory already shuts them in.
  find "$dir/metadata" "$dir/system" -maxdepth 1 -type f -perm /077 -exec chmod go-rwx {} +
}

# 秘密の写し (0600)。ホストの <設定名>.secrets.env が失われても、次のセットアップが
# ここから読み戻す (PA-166)。値は base64 で書く: ホスト側は source せずに読むので、
# 1 行 1 値で引用の規則を持たない形にしておく。
write_setup_secrets_copy() {
  local dir="$RAG_CONTAINER_DATA_DIR/system" tmp name
  [[ -n "${RAG_SECRET_NAMES:-}" ]] || return 0
  mkdir -p "$dir"
  tmp="$(mktemp "$dir/.setup-secrets.XXXXXX")"
  {
    printf '# GENERATED by rag-container-install.sh -- setup secrets, base64 (async-setup.sh reads them back)\n'
    for name in $RAG_SECRET_NAMES; do
      [[ -n "${!name:-}" ]] || continue
      printf '%s=%s\n' "$name" "$(printf '%s' "${!name}" | base64 -w0)"
    done
  } >"$tmp"
  chmod 0600 "$tmp"
  mv -f "$tmp" "$dir/setup-secrets.env"
}

# coolwsd に渡す --o: の引数 (compose の extra_params)。
# net.post_allow は、WOPI を通らずに文書を受ける REST (convert-to・get-thumbnail・extract-*)
# を、送信元のアドレスで絞る唯一の設定である。イメージの既定は 192.168/16・172.16/12・
# 10/8 とループバックで、Caddy と docker を通った要求は docker のゲートウェイ (172.x)
# から来るので、外の誰でも通ってしまう。アプリはこの REST を呼ばない (WebSocket と
# insertfile・download・clipboard は post_allow の対象でない) ので、ループバックだけにする。
# Caddy の許可表 (CADDY_COLLABORA_ALLOWED) は 1 枚目で、これは coolwsd の側の 2 枚目 (SE-52)。
# 上書きは添字ごとなので、既定の件数 (26.04 では 5 件) を超えて 8 件まで書く。版が上がって
# 既定が増えても、8 件までは閉じたままになる。COLLABORA_IMAGE を上げたら coolwsd.xml の
# net.post_allow の host の数を確かめる。
# 添字なしの host (XML の先頭の 1 件) は host[0] と別の鍵で、既定の 192.168.0.0/16 がこれに
# 入っている。添字つきだけを書くと先頭の 1 件が残り、docker のブリッジが 192.168.x になる配備
# (172.x を使い切った後の既定) では REST が通った。添字なしの鍵も書く (SE-53)。
#
# net.lok_allow は、文書の中身 (リンク画像・外部セル参照・WEBSERVICE) がエンジンに出させる
# 取得の宛先で、既定はプライベート範囲 3 つとループバックと localhost である。コンテナから見ると
# docker のゲートウェイ・LXD コンテナのほかのアドレス・LAN で、署名済み利用者の文書がそこへ GET を
# 出させられた (SE-53)。取得先は WOPI ホスト (storage.wopi。暗黙に許可へ加わる) だけでよいので、
# 全部を何にも一致しない正規表現にする (a の前に行頭は無い)。post_allow の host も暗黙に加わる
# (allow="true") ので、net.post_allow[@allow]=false で外す。REST の送信元の絞りはこの属性と別なので
# 変わらない。上書きの仕方は net.post_allow と同じ (添字なし + 0〜7)。実効値は、起動ログの
# "Adding trusted LOK_ALLOW host" の行で読める。
collabora_extra_params() {
  local params="--o:ssl.enable=false --o:ssl.termination=true" i
  params+=" --o:net.post_allow[@allow]=false"
  params+=" --o:net.post_allow.host=127.0.0.1/32"
  params+=" --o:net.lok_allow.host=a^"
  for i in 0 1 2 3 4 5 6 7; do
    if ((i == 1)); then
      params+=" --o:net.post_allow.host[${i}]=::1/128"
    else
      params+=" --o:net.post_allow.host[${i}]=127.0.0.1/32"
    fi
    params+=" --o:net.lok_allow.host[${i}]=a^"
  done
  printf '%s\n' "$params"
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
  # The generated SearXNG settings carry secret_key, so they live outside the
  # source tree (a dev setup bind-mounts the repository over /opt/rag-system,
  # and a generated copy once ended up committed) and are readable by root
  # only; SearXNG's entrypoint chowns its config directory to its own user
  # (PA-179).
  searxng_config_dir="/etc/rag-system/searxng"
  local wopi_origin wopi_extra_host="" wopi_target wopi_host wopi_address
  wopi_origin="$(url_scheme "$FS_WOPI_CALLBACK_URL")://$(url_hostport "$FS_WOPI_CALLBACK_URL")"
  # A WOPI host that is another machine, named: its name is given to Collabora
  # as the address the guard lets through (wopi_host_address), as Docker's
  # resolver cannot ask from a network that is filtered (SE-53).
  wopi_target="$(wopi_callback_target)" || die "FS_WOPI_CALLBACK_URL が読めません: $FS_WOPI_CALLBACK_URL"
  read -r wopi_host _ <<<"$wopi_target"
  wopi_address="$(wopi_host_address "$wopi_host")"
  if [[ "$wopi_host" =~ ^[A-Za-z0-9.-]+$ && ! "$wopi_host" =~ ^[0-9.]+$ && "$wopi_address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    wopi_extra_host="      - \"${wopi_host}:${wopi_address}\""$'\n'
  fi
  searxng_settings_path="$searxng_config_dir/settings.yml"
  mkdir -p "$searxng_config_dir"
  # Both files hold secrets (secret_key; the Authentik and PostgreSQL passwords),
  # so each is created 0600 before it is written.
  install -m 0600 /dev/null "$searxng_settings_path"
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
  # Authentik's network is made here rather than by compose, so that its
  # gateway is known: Caddy (on this host) reaches Authentik through
  # 127.0.0.1:9000 and docker-proxy, i.e. from that address, the one Authentik
  # takes X-Forwarded-For from. Its default trusted every private range, the
  # compose networks among them (security-review-2026-10-07.md SC-80).
  local identity_gateway
  docker network inspect ragstack_identity >/dev/null 2>&1 \
    || docker network create --label rag-system.network=identity ragstack_identity >/dev/null
  identity_gateway="$(docker network inspect ragstack_identity --format '{{(index .IPAM.Config 0).Gateway}}')"
  [[ "$identity_gateway" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] \
    || die "ragstack_identity のゲートウェイが分かりません: ${identity_gateway:-なし}"
  # Collabora's network is made here too, for its bridge: the rules that let
  # it out to the app's port only (guard_office_table, SE-53) name it. A
  # network that compose made before keeps the bridge it has (office_network_bridge).
  docker network inspect ragstack_office >/dev/null 2>&1 \
    || docker network create --label rag-system.network=office -o com.docker.network.bridge.name=rag-office ragstack_office >/dev/null
  install -m 0600 /dev/null /opt/rag-system/deploy/support-services/docker-compose.yml
  cat >/opt/rag-system/deploy/support-services/docker-compose.yml <<EOF
# Each service is on the networks of what it talks to and no others: one that
# a crafted file took over (Collabora parses documents) reached Valkey and
# SearXNG, which ask for no key, and Authentik's own port, which trusted
# whatever source it was told (security-review-2026-10-07.md SC-80).
services:
  qdrant:
    image: ${QDRANT_IMAGE}
    restart: unless-stopped
    networks:
      - qdrant
    ports:
      - "127.0.0.1:6333:6333"
    environment:
      # Every client (backend, index worker) sends it; without it anything on
      # the compose network (e.g. Collabora fetching a WOPISrc) could read and
      # write the vectors (PA-297).
      QDRANT__SERVICE__API_KEY: ${QDRANT_API_KEY}
    volumes:
      - "${qdrant_volume}"

  core:
    container_name: searxng-core
    image: docker.io/searxng/searxng:${SEARXNG_VERSION}
    restart: unless-stopped
    networks:
      - search
    ports:
      - "127.0.0.1:${SEARXNG_PORT}:${SEARXNG_PORT}"
    volumes:
      - "${searxng_config_dir}:/etc/searxng"
      - "${searxng_core_volume}"

  valkey:
    container_name: searxng-valkey
    image: ${VALKEY_IMAGE}
    command: valkey-server --save 30 1 --loglevel warning
    restart: unless-stopped
    # No key: on its network there is SearXNG only, which would hold it.
    networks:
      - search
    volumes:
      - "${searxng_valkey_volume}"

  collabora:
    image: ${COLLABORA_IMAGE}
    restart: unless-stopped
    # Alone: it reaches the app through Caddy on this host (host-gateway).
    networks:
      - office
    ports:
      - "127.0.0.1:9980:9980"
    extra_hosts:
      # Lets Collabora reach the app entry point (Caddy) for WOPI callbacks.
      - "host.docker.internal:host-gateway"
${wopi_extra_host}    environment:
      # The only WOPI host is our own backend, reached at FS_WOPI_CALLBACK_URL
      # (the backend rewrites every WOPISrc to it). Collabora is published
      # through Caddy, so anyone can open /cool/<WOPISrc>/ws: without this list
      # it fetched CheckFileInfo / GetFile from whatever host the WOPISrc named
      # (SSRF into the compose network). The old domain '.*' is ignored by
      # current coolwsd, which then trusted the first host to connect (PA-156).
      aliasgroup1: "${wopi_origin}"
      # ssl の 2 項目と、REST の送信元をループバックに閉じる net.post_allow (SE-52)。
      extra_params: "$(collabora_extra_params)"
      dictionaries: "en_US ja"

  authentik-postgresql:
    image: ${AUTHENTIK_POSTGRES_IMAGE}
    restart: unless-stopped
    environment:
      POSTGRES_DB: authentik
      POSTGRES_USER: authentik
      POSTGRES_PASSWORD: ${AUTHENTIK_PG_PASS}
    networks:
      - identity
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
      AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS: "${identity_gateway}/32"
      AUTHENTIK_POSTGRESQL__HOST: authentik-postgresql
      AUTHENTIK_POSTGRESQL__NAME: authentik
      AUTHENTIK_POSTGRESQL__USER: authentik
      AUTHENTIK_POSTGRESQL__PASSWORD: ${AUTHENTIK_PG_PASS}
      AUTHENTIK_SECRET_KEY: ${AUTHENTIK_SECRET_KEY}
      AUTHENTIK_BOOTSTRAP_USERNAME: ${AUTHENTIK_BOOTSTRAP_USERNAME}
      AUTHENTIK_BOOTSTRAP_EMAIL: ${AUTHENTIK_BOOTSTRAP_EMAIL}
      AUTHENTIK_BOOTSTRAP_PASSWORD: ${AUTHENTIK_BOOTSTRAP_PASSWORD}
    shm_size: 512mb
    volumes:
      - "${authentik_data_volume}"
      - "${authentik_templates_volume}"
    networks:
      - identity
      # The LDAP outpost reaches it at authentik-server:9000 from its network.
      - ldap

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
    shm_size: 512mb
    networks:
      - identity
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - "${authentik_data_volume}"
      - "${authentik_certs_volume}"
      - "${authentik_templates_volume}"

networks:
  qdrant: {}
  search: {}
  office:
    external: true
    name: ragstack_office
  identity:
    external: true
    name: ragstack_identity
  # The LDAP outpost's network: Authentik's controller makes the outpost on it
  # (docker_network in configure_authentik.py) and publishes 389 / 636 for
  # SSSD and the backend. A port published with no address went to every
  # address of the container, past Caddy and its record of who asked, and
  # the controller has no setting for one; a network sets it for what it
  # publishes (security-review-2026-10-07.md SC-73).
  ldap:
    driver_opts:
      com.docker.network.bridge.host_binding_ipv4: "127.0.0.1"
EOF
}

# SearXNG's cache. Not a setting: it only follows SearXNG.
VALKEY_IMAGE=docker.io/valkey/valkey:9.1.2-alpine@sha256:48332870af354a799964c0012ae1194a0bf2bf894eb508f945810596dc2d8d11

# The compose file's images are pinned by digest (security-review-2026-10-06.md
# SR-80): a tag such as latest is pulled again on every setup, and whatever it
# points to then runs. The defaults carry digests; a value from the config
# without one is pulled by its tag, which the setup points out. Moving to a
# newer image: docs/setup.md (固定した版とハッシュの更新).
warn_unpinned_images() {
  local name value
  for name in QDRANT_IMAGE COLLABORA_IMAGE AUTHENTIK_IMAGE AUTHENTIK_POSTGRES_IMAGE SEARXNG_VERSION; do
    value="${!name:-}"
    [[ "$value" == *@sha256:* ]] && continue
    log "WARNING: $name=$value はダイジェスト (@sha256:...) で固定していないので、タグの指す中身をそのまま pull します (docs/setup.md「固定した版とハッシュの更新」)"
  done
}

start_support_services() {
  log "Starting Qdrant, SearXNG, Collabora, and Authentik"
  warn_unpinned_images
  docker compose -p ragstack -f /opt/rag-system/deploy/support-services/docker-compose.yml pull
  docker compose -p ragstack -f /opt/rag-system/deploy/support-services/docker-compose.yml up -d
}

# AI チャットの run_code が使い捨てで起動する像 (chat-code-execution-2026-09-24.md)。
# 常駐しないので compose には載せず、ローカルに像があることだけを保証する。
# FS_CODE_SANDBOX_ENABLED=false のときは作らない (600MB 級のダウンロードなので)。
ensure_code_sandbox_image() {
  [[ "${FS_CODE_SANDBOX_ENABLED:-false}" == "true" ]] || return 0
  local image="${FS_CODE_SANDBOX_IMAGE:-rag-code-sandbox:1}" source built
  # The image carries the hash of what it was built from, and is built again
  # when that changes: present under its tag, an image from an older
  # Dockerfile (one that installed without hashes, SC-72) stayed for good.
  source="$(cat /opt/rag-system/deploy/code-sandbox/Dockerfile /opt/rag-system/deploy/code-sandbox/requirements.txt | sha256sum | awk '{print $1}')"
  built="$(docker image inspect -f '{{index .Config.Labels "rag-system.source"}}' "$image" 2>/dev/null || true)"
  if [[ "$built" == "$source" ]]; then
    log "Code sandbox image already present: $image"
    return 0
  fi
  log "Building code sandbox image: $image"
  docker build --label "rag-system.source=$source" -t "$image" /opt/rag-system/deploy/code-sandbox
}

configure_authentik() {
  log "Configuring Authentik OIDC, LDAP provider, groups, role, and outpost"
  remove_outpost_off_its_network
  local token_lines token_key token_identifier
  token_lines="$(authentik_setup_token)" || die "Authentik に、このセットアップの API トークンを作れませんでした (AUTHENTIK_WAIT_TIMEOUT_SECONDS=${AUTHENTIK_WAIT_TIMEOUT_SECONDS})"
  token_key="$(sed -n 's/^RAG_SETUP_TOKEN_KEY=//p' <<<"$token_lines")"
  token_identifier="$(sed -n 's/^RAG_SETUP_TOKEN_IDENTIFIER=//p' <<<"$token_lines")"
  AUTHENTIK_SETUP_TOKEN="$token_key" AUTHENTIK_SETUP_TOKEN_IDENTIFIER="$token_identifier" \
    python3 /opt/rag-system/scripts/setup/configure_authentik.py
  verify_authentik_outpost_image
}

# An API token for this setup's run of configure_authentik.py only: 30
# minutes, and the script deletes it when it is done. Authentik made the old
# one (authentik-bootstrap-token) from AUTHENTIK_BOOTSTRAP_TOKEN in its
# environment, as akadmin's, with no expiry, again on each start; anyone
# holding a copy of the setup's secrets kept the whole admin API, whatever
# akadmin's password became (security-review-2026-10-07.md SC-76). Made with
# `ak shell` in the worker, for the bootstrap user (or a superuser), once
# Authentik has made it. Prints the identifier and the key.
authentik_setup_token() {
  local worker code output attempt attempts
  code='
import os, secrets
from datetime import timedelta
from django.utils.timezone import now
from authentik.core.models import Token, TokenIntents, User
users = User.objects.filter(is_active=True)
user = users.filter(username=os.environ["RAG_SETUP_ADMIN"]).first() or users.filter(ak_groups__is_superuser=True).first()
if user is None:
    raise SystemExit("no admin yet")
token = Token.objects.create(
    identifier="rag-setup-" + secrets.token_hex(8),
    intent=TokenIntents.INTENT_API,
    user=user,
    expiring=True,
    expires=now() + timedelta(minutes=30),
    description="RAG System setup (one run)",
)
print("RAG_SETUP_TOKEN_IDENTIFIER=" + token.identifier)
print("RAG_SETUP_TOKEN_KEY=" + token.key)
'
  attempts=$(( (AUTHENTIK_WAIT_TIMEOUT_SECONDS + 4) / 5 ))
  (( attempts >= 1 )) || attempts=1
  for attempt in $(seq 1 "$attempts"); do
    worker="$(docker ps -q --filter label=com.docker.compose.project=ragstack --filter label=com.docker.compose.service=authentik-worker | head -1)"
    if [[ -n "$worker" ]] \
      && output="$(docker exec -e RAG_SETUP_ADMIN="${AUTHENTIK_BOOTSTRAP_USERNAME:-akadmin}" "$worker" ak shell -c "$code" 2>/dev/null)" \
      && [[ "$output" == *RAG_SETUP_TOKEN_KEY=* ]]; then
      grep '^RAG_SETUP_TOKEN_' <<<"$output"
      return 0
    fi
    (( attempt < attempts )) && sleep 5
  done
  return 1
}

# An LDAP outpost made before it had a network of its own (ragstack_ldap)
# publishes 389 / 636 on every address, and Authentik does not move it when
# its docker_network changes. It goes here; the outpost update in
# configure_authentik.py has Authentik make it anew on ragstack_ldap
# (security-review-2026-10-07.md SC-73).
remove_outpost_off_its_network() {
  local container networks
  for container in $(docker ps -aq --filter label=io.goauthentik.outpost-uuid); do
    networks="$(docker inspect "$container" --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}')"
    if [[ " $networks" != *" ragstack_ldap "* ]]; then
      log "Removing the LDAP outpost on ${networks% } (Authentik makes it again on ragstack_ldap)"
      docker rm -f "$container" >/dev/null
    fi
  done
  # The one network every service shared before they had their own (SC-80);
  # it goes once nothing is on it.
  docker network rm ragstack_default >/dev/null 2>&1 || true
}

# The LDAP outpost's image is the one the compose file cannot pin: Authentik's
# worker pulls it by the tag AUTHENTIK_OUTPOST_IMAGE (the controller makes the
# container anew when the value is not the running image's tag, so a value
# with a digest would make it anew again and again; security-review-2026-10-06.md
# SR-80). The image that runs is checked here instead, once the outpost exists,
# against AUTHENTIK_OUTPOST_IMAGE_DIGEST. A tag moved to another image, or a
# way to the registry that gave one, is the case: the outpost answers every bind
# of the WebDAV and SMB logins and the user and group lookups of SSSD
# (security-review-2026-10-10.md SD-94). It warns and goes on: the setup has
# nothing it could do with the container once it has run.
#
# 0: every outpost container runs the digest, 1: one runs another, 2: none yet.
# The digest is what the image was pulled as (RepoDigests) or the image's own
# id (the id is the digest where Docker keeps images in containerd).
authentik_outpost_image_state() {
  local expected="$1" container image_id repo_digests found=0 matched
  for container in $(docker ps -aq --filter label=io.goauthentik.outpost-uuid); do
    found=1
    image_id="$(docker inspect -f '{{.Image}}' "$container" 2>/dev/null || true)"
    repo_digests="$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id" 2>/dev/null || true)"
    matched=0
    if [[ "$image_id" == "$expected" ]] || grep -qE -- "@${expected}\$" <<<"$repo_digests"; then
      matched=1
    fi
    (( matched )) || return 1
  done
  (( found )) || return 2
  return 0
}

verify_authentik_outpost_image() {
  local expected="${AUTHENTIK_OUTPOST_IMAGE_DIGEST:-}" waited=0 limit="${OUTPOST_IMAGE_CHECK_SECONDS:-180}" state container actual
  if [[ -z "$expected" ]]; then
    log "WARNING: AUTHENTIK_OUTPOST_IMAGE_DIGEST が空なので、LDAP のアウトポストの像 (${AUTHENTIK_OUTPOST_IMAGE}) のダイジェストは照合しません (docs/setup.md「固定した版とハッシュの更新」)"
    return 0
  fi
  if ! [[ "$expected" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    log "WARNING: AUTHENTIK_OUTPOST_IMAGE_DIGEST=$expected は sha256:<64 桁の 16 進> の形ではないので、アウトポストの像は照合しません"
    return 0
  fi
  # Authentik's worker makes the container some time after the outpost is
  # saved (it pulls the image first), and an older container may still be
  # there until then: wait for one that matches, and say what ran if none does.
  while :; do
    state=0
    authentik_outpost_image_state "$expected" || state=$?
    if (( state == 0 )); then
      log "LDAP outpost image matches the pinned digest ($expected)"
      return 0
    fi
    (( waited >= limit )) && break
    sleep 5
    waited=$(( waited + 5 ))
  done
  if (( state == 2 )); then
    log "WARNING: LDAP のアウトポストのコンテナが ${limit} 秒たっても見つからないので、像のダイジェストを照合できませんでした (Authentik の worker のログを見てください)"
    return 0
  fi
  actual=""
  for container in $(docker ps -aq --filter label=io.goauthentik.outpost-uuid); do
    actual+=" $(docker inspect -f '{{.Config.Image}} {{.Image}}' "$container" 2>/dev/null || true)"
  done
  log "WARNING: 動いている LDAP のアウトポストの像が固定したダイジェストと違います。固定: $expected、動いている像:${actual:- (取得できません)}。配布元か取得の経路で像が差し替わった可能性があります。意図して上げたなら AUTHENTIK_OUTPOST_IMAGE_DIGEST を取り直してください (docs/setup.md「固定した版とハッシュの更新」)"
  return 0
}

# 値を、systemd の EnvironmentFile と bash の source のどちらでも同じ値に読める形で
# 引用する (PA-165)。どちらも二重引用符の中では \" \\ \$ \` の 4 つだけをエスケープと
# して読み、ほかの \ はそのまま、改行もそのまま値に入る。以前の ${var@Q} は、改行や '
# を含むと $'…' や '\'' の連結になり、systemd はそれを解釈せずに壊れた値を渡した。
env_quote() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  value="${value//\$/\\\$}"
  value="${value//\`/\\\`}"
  printf '"%s"' "$value"
}

# systemd が EnvironmentFile で読む env ファイルの 1 行 (NAME="値")
env_line() {
  printf '%s=%s\n' "$1" "$(env_quote "$2")"
}

# Writes stdin to an env file, 0600. mktemp makes the file 0600 from the start
# (a new file written with `>` was 0644 until the chmod after it), and the
# rename swaps it in whole.
write_env_file() {
  local path="$1" tmp
  tmp="$(mktemp "$path.XXXXXX")"
  cat >"$tmp"
  mv -f "$tmp" "$path"
}

# One env line for each setting in a write list (RAG_*_ENV_VARS).
env_setting_lines() {
  local setting_name
  for setting_name in $1; do
    env_line "$setting_name" "${!setting_name-}"
  done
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
    env_line RAG_DATA_DIR "$RAG_CONTAINER_DATA_DIR"
    env_setting_lines "${RAG_BACKEND_ENV_VARS:?}"
    # 上の値のうち既定値で埋めたもの (運用者は書いていない)。バックエンドは
    # 設定 DB に無いところだけをこれで埋める (PA-16)。
    env_line FS_ENV_DEFAULTED "${RAG_DEFAULTED_SETTINGS:-}"
    env_line FS_NO_AUTH_ALLOWED "${RAG_NO_AUTH_ALLOWED:-false}"
    env_line MALLOC_ARENA_MAX 2
    env_line AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR /run/rag-system/native-backends/llama
    env_line GGML_BACKEND_STATE_DIR /run/rag-system/native-backends/llama
    env_line WHISPER_CPP_BACKEND_STATE_DIR /run/rag-system/native-backends/whisper
    env_line FS_OIDC_ISSUER_URL "${AUTHENTIK_PUBLIC_URL%/}/application/o/rag-system/"
    env_line FS_OIDC_CLIENT_ID "$OIDC_CLIENT_ID"
    env_line FS_OIDC_CLIENT_SECRET "$OIDC_CLIENT_SECRET"
    env_line FS_OIDC_REDIRECT_URL "${APP_PUBLIC_URL%/}/api/auth/callback"
  } | write_env_file /etc/rag-system/backend.env
}

# The other units read env files of their own, holding only the names their
# process reads (security-review-2026-10-06.md SR-37): the settings whose write
# targets carry the unit's letter (a / i / w / l in settings_table) and the
# fixed lines in the function. EnvironmentFile= puts every line of the file
# into the process's environment, where any process of the same uid reads it
# in /proc/<pid>/environ (the file's 0600 does not help: systemd reads it as
# root). backend.env carries what only the backend uses (FS_COOKIE_KEY,
# FS_WOPI_TOKEN_SECRET, FS_SHARE_COOKIE_SECRET, the OIDC client secret,
# FS_BACKENDS with any Drive credentials), and so did these processes while
# they read it. scripts/check-settings-registry.sh (e) checks that each
# process's file has the names the process reads.

# The Python AI services (rag-yomitoku / rag-face / rag-clip): the AI token
# (FS_AI_INTERNAL_API_TOKEN) and their own settings.
write_ai_env() {
  log "Writing AI Worker environment"
  {
    printf '# GENERATED by rag-container-install.sh -- 手編集禁止 (次回セットアップで上書きされる)\n'
    # glibc malloc アリーナを制限し、解放済みモデルメモリを OS へ返せるようにする
    env_line MALLOC_ARENA_MAX 2
    env_setting_lines "${RAG_AI_ENV_VARS:?}"
  } | write_env_file /etc/rag-system/ai-worker.env
}

# The index worker (rag-index-worker, user rag-index): the full token
# (FS_INTERNAL_API_TOKEN, it reads every user's files through the backend's
# internal API), QDRANT_API_KEY, OPENAI_API_KEY (captions on an `openai` row
# without a key of its own), the embedding server's key and the AI token.
write_index_worker_env() {
  log "Writing index worker environment"
  {
    printf '# GENERATED by rag-container-install.sh -- 手編集禁止 (次回セットアップで上書きされる)\n'
    env_line RAG_DATA_DIR "$RAG_CONTAINER_DATA_DIR"
    env_setting_lines "${RAG_INDEX_ENV_VARS:?}"
    env_line MALLOC_ARENA_MAX 2
    env_line AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR /run/rag-system/native-backends/llama
    env_line GGML_BACKEND_STATE_DIR /run/rag-system/native-backends/llama
    env_line WHISPER_CPP_BACKEND_STATE_DIR /run/rag-system/native-backends/whisper
  } | write_env_file /etc/rag-system/index-worker.env
}

# The whisper service (rag-whisper): the AI token, which checks the requests
# it gets, and no other key.
write_whisper_env() {
  log "Writing whisper service environment"
  {
    printf '# GENERATED by rag-container-install.sh -- 手編集禁止 (次回セットアップで上書きされる)\n'
    env_line RAG_DATA_DIR "$RAG_CONTAINER_DATA_DIR"
    env_setting_lines "${RAG_WHISPER_ENV_VARS:?}"
    env_line MALLOC_ARENA_MAX 2
    env_line WHISPER_CPP_BACKEND_STATE_DIR /run/rag-system/native-backends/whisper
    env_line GGML_BACKEND_STATE_DIR /run/rag-system/native-backends/whisper
  } | write_env_file /etc/rag-system/whisper.env
}

# The embedding server (rag-llama-embedding): which llama-server to start, and
# its own API key, which llama-server reads as LLAMA_API_KEY (not on the
# command line, where /proc/<pid>/cmdline shows it to everyone). Without one,
# any local process could use its single slot or stand in for it
# (security-review-2026-10-06.md SR-74). No other key.
write_embedding_env() {
  log "Writing embedding server environment"
  {
    printf '# GENERATED by rag-container-install.sh -- 手編集禁止 (次回セットアップで上書きされる)\n'
    env_line LLAMA_API_KEY "${LLAMA_CPP_EMBEDDING_SERVER_API_KEY:?}"
    env_setting_lines "${RAG_EMBEDDING_ENV_VARS:?}"
    env_line MALLOC_ARENA_MAX 2
    env_line AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR /run/rag-system/native-backends/llama
    env_line GGML_BACKEND_STATE_DIR /run/rag-system/native-backends/llama
  } | write_env_file /etc/rag-system/embedding.env
}

# The env files of the units this node runs. An AI node (RAG_NODE_ROLE=ai)
# has no index worker and no embedding server.
write_service_envs() {
  write_whisper_env
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    rm -f /etc/rag-system/index-worker.env /etc/rag-system/embedding.env
  else
    write_index_worker_env
    write_embedding_env
  fi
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
  # Made 0600 before the bind password goes in: written under root's umask
  # 022, the first one was 0644 until the chmod after it
  # (security-review-2026-10-07.md SC-74).
  install -m 0600 -o root -g root /dev/null /etc/sssd/sssd.conf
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
# ldaps:// のときに証明書を検証する (backend の LDAP クライアントと同じ判断)。
# 既定の ldap://127.0.0.1 は TLS を使わないので、この行は効かない。
ldap_tls_reqcert = demand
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
# 名前を丸ごと名前として読む。既定の式 (名前@ドメイン を分ける) のままだと、
# `victim@authentik` を引いた getpwnam が victim の項目を返し、IdP 上の別の
# 利用者が victim として入れる (security-review-2026-10-12.md SE-12)。
re_expression = ^(?P<name>.+)$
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
    # The FUSE decides who may change a time or an extended attribute (the
    # owner, or a user with Write for user.*), and smbd cannot tell it who is
    # asking when it goes back to root. Both of these make it do that: after
    # a refusal it becomes root and retries the utimensat (dos filetimes) and
    # the write of user.DOSATTRIB (store dos attributes), judging by an NT ACL
    # built from the 0777 the FUSE reports for every inode. The retry reaches
    # the FUSE as uid 0, which it lets through. With store dos attributes off,
    # map archive would move the owner's x bit instead (security-review-2026-10-12.md SE-29).
    dos filetimes = no
    store dos attributes = no
    map archive = no
    dos filemode = no

[${FS_SMB_SHARE_NAME}]
    path = ${FS_MOUNT_POINT}
    browseable = yes
    read only = no
EOF
  # An account is locked for 30 minutes after 10 wrong passwords (the count
  # forgets after 30 minutes without one). Without it, anyone who reached 445
  # could try a user's password, which is their Authentik password (api/smb.rs
  # syncs it), without end; and through the LXD proxy every try comes from
  # 127.0.0.1, so no address could be stopped instead
  # (security-review-2026-10-07.md SC-75).
  pdbedit -P "bad lockout attempt" -C 10 >/dev/null
  pdbedit -P "lockout duration" -C 30 >/dev/null
  pdbedit -P "reset count minutes" -C 30 >/dev/null
  systemctl disable --now nmbd >/dev/null 2>&1 || true
  systemctl enable smbd >/dev/null 2>&1 || true
  systemctl restart smbd
}

build_backend() {
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    # AI ノードにバックエンドは無いが、whisper サービスは同じ cargo
    # ワークスペースの whisper_service バイナリなので、それと変換の仲介だけを単体ビルドする。
    [[ "$INSTALL_AI_WHISPER" == "true" ]] || return 0
    log "Building whisper_service only (AI node)"
    install_rust
    # shellcheck disable=SC1091
    source "$HOME/.cargo/env"
    cd /opt/rag-system/apps/backend-rs
    # rag_convert_run too: the Whisper service's ffmpeg runs through the
    # converter broker (SC-18).
    CARGO_TARGET_DIR="$BACKEND_TARGET_DIR" cargo build --release --bin whisper_service --bin rag_convert_run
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
  CARGO_TARGET_DIR="$BACKEND_TARGET_DIR" cargo build --release --bins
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
  # Skip the whole build when nothing that feeds it changed (same idea as the
  # venv marker below). Before this every setup run paid tsc + Rollup and
  # copied the 450 MB public/ tree into dist/ (efficiency-fixes-2026-09-19.md 段 7).
  local build_hash build_marker
  # Content hash of everything the bundle depends on (git is not available in
  # the container, so hash the files themselves).
  build_hash="$(find src preview-runtime index.html vite.config.ts package.json pnpm-lock.yaml tsconfig*.json \
      -type f -print0 2>/dev/null | sort -z | xargs -0 sha256sum | sha256sum | awk '{print $1}')"
  build_marker=/var/lib/rag-system/frontend-build.sha256
  # The bundle is kept outside the source tree (PA-168), so an unchanged
  # frontend is not rebuilt after the tree is replaced.
  local bundle="$FRONTEND_STATE_DIR/bundle"
  mkdir -p "$FRONTEND_STATE_DIR"
  if [[ -f "$bundle/index.html" && -n "$build_hash" && "$build_hash" == "$(cat "$build_marker" 2>/dev/null || true)" ]]; then
    log "Frontend build is up to date; skipping pnpm install/build"
  else
    # dist may be the link to the published site left by an earlier run on
    # this tree; vite must not empty that.
    [[ -L dist ]] && rm -f dist
    pnpm install --frozen-lockfile
    pnpm build
    rm -rf "$bundle.new" "$bundle.old"
    cp -a dist "$bundle.new"
    [[ -e "$bundle" ]] && mv "$bundle" "$bundle.old"
    mv "$bundle.new" "$bundle"
    rm -rf "$bundle.old"
    printf '%s\n' "$build_hash" >"$build_marker"
  fi
  # Publish the bundle plus public/ (vite.config.ts sets copyPublicDir=false)
  # as a new site directory, then point "current" (Caddy's root) at it in one
  # rename, so the site never disappears while it is replaced. public/ is
  # hard-linked from the tree (instant, no second copy on disk); a copy when
  # the two live on different filesystems.
  local site
  site="$(mktemp -d "$FRONTEND_STATE_DIR/site.XXXXXX")"
  chmod 0755 "$site"
  cp -al "$bundle/." "$site/" 2>/dev/null || cp -a "$bundle/." "$site/"
  if [[ -d public ]]; then
    cp -al public/. "$site/" 2>/dev/null || cp -a public/. "$site/"
  fi
  ln -sfn "$site" "$FRONTEND_STATE_DIR/current.new"
  mv -T "$FRONTEND_STATE_DIR/current.new" "$FRONTEND_STATE_DIR/current"
  find "$FRONTEND_STATE_DIR" -mindepth 1 -maxdepth 1 -name 'site.*' ! -path "$site" -exec rm -rf {} +
  # The backend reads index.html for its /share pages from the tree.
  rm -rf dist
  ln -s "$FRONTEND_STATE_DIR/current" dist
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
  local venv="$AI_WORKER_VENV"
  # Rebuild the venv from scratch when the requirements change: pip treats an
  # already-installed PyPI wheel (e.g. torchvision 0.28.0) as satisfying an
  # unpinned requirement, so an in-place install would keep a stale build
  # instead of pulling the +cu126 variant from the selected index.
  local req_hash marker
  req_hash="$(sha256sum \
    /opt/rag-system/apps/ai-worker/requirements.txt \
    /opt/rag-system/apps/ai-worker/requirements-bootstrap.txt \
    /opt/rag-system/apps/ai-worker/install_worker_requirements.py \
    /opt/rag-system/apps/ai-worker/locks/*.txt \
    | sha256sum | awk '{print $1}')"
  # The venv and its marker are outside the source tree (PA-168), so a new
  # tree with the same requirements keeps the venv.
  marker=$RAG_STATE_DIR/ai-worker-requirements.sha256
  if [[ -x "$venv/bin/python" && "$req_hash" == "$(cat "$marker" 2>/dev/null || true)" ]]; then
    log "AI Worker venv is up to date; skipping reinstall"
    return
  fi
  rm -rf "$venv"
  python3 -m venv "$venv"
  # The venv's own tools from a hashed list, wheels only (SC-72).
  "$venv/bin/python" -m pip install --require-hashes --only-binary :all: \
    -r /opt/rag-system/apps/ai-worker/requirements-bootstrap.txt
  "$venv/bin/python" /opt/rag-system/apps/ai-worker/install_worker_requirements.py \
    --python "$venv/bin/python" \
    --requirements /opt/rag-system/apps/ai-worker/requirements.txt
  printf '%s\n' "$req_hash" >"$marker"
}

# realesrgan-ncnn-vulkan, which the backend starts for the upscale (as the
# converter user, SR-44). It lives outside the data directory, where only root
# may write: in the data directory (tools/, before), anyone who could write to
# RAG_DATA_DIR's parent on the host could swap it and have it run in the
# container (security-review-2026-10-06.md SR-43). What is in place is checked
# against the release's hashes on every run, and fetched again on any
# difference, not taken as installed for being there.
REALESRGAN_ZIP_SHA256=e5aa6eb131234b87c0c51f82b89390f5e3e642b7b70f2b9bbe95b6a285a40c96
REALESRGAN_BINARY_SHA256=22c2296a39b40cc43ac92615c827ab6d4b60b7142e8cee59f718e3f8e2cdbda9
REALESRGAN_MODELS_SHA256='548a36f9c3f4ab8da56cd3b13badf23968bee207b396dad14d04b830e5f2ab2d  realesr-animevideov3-x2.bin
b88ff4f00ebf019a7fdac17fdd45a7fd3665d37509efc5baf2e4da2e24420a04  realesr-animevideov3-x2.param
548a36f9c3f4ab8da56cd3b13badf23968bee207b396dad14d04b830e5f2ab2d  realesr-animevideov3-x3.bin
d1a5755008791d09b57e3425fc9dd0bd26b00fdf79c606210bc0e693f8230881  realesr-animevideov3-x3.param
548a36f9c3f4ab8da56cd3b13badf23968bee207b396dad14d04b830e5f2ab2d  realesr-animevideov3-x4.bin
850a248e7c14c27e5bd8cf7265113a9441036a7db63963bb8aa5169d788a435e  realesr-animevideov3-x4.param
fe01c269cfd10cdef8e018ab66ebe750cf79c7af4d1f9c16c737e1295229bacc  realesrgan-x4plus-anime.bin
2b8fb6e0ae4d2d85704ca08c119a2f5ea40add4f2ecd512eb7f4cd44b6127ed4  realesrgan-x4plus-anime.param
713ee713b0353afaa27976f0563a64a5043bd70b9bd8936c2e26e25ebcdbcddf  realesrgan-x4plus.bin
35330ececcea33b6c397a72548e788d5d53becee4734c50b7fada36e89f10a86  realesrgan-x4plus.param'

# True when the binary and every model are regular files (not symlinks) with
# the release's bytes.
realesrgan_installed_matches() {  # <binary> <model dir>
  local binary="$1" model_dir="$2" sum name
  [[ -f "$binary" && ! -L "$binary" && -x "$binary" ]] || return 1
  printf '%s  %s\n' "$REALESRGAN_BINARY_SHA256" "$binary" | sha256sum --check --quiet --status - || return 1
  while read -r sum name; do
    [[ -f "$model_dir/$name" && ! -L "$model_dir/$name" ]] || return 1
    printf '%s  %s\n' "$sum" "$model_dir/$name" | sha256sum --check --quiet --status - || return 1
  done <<<"$REALESRGAN_MODELS_SHA256"
}

# True when <path> (resolved) and every directory above it belong to root and
# only root may write them: neither the group nor others, sticky or not.
path_is_root_only() {  # <path>
  local path
  path="$(realpath -m -- "$1")"
  while :; do
    if [[ -e "$path" ]]; then
      [[ "$(stat -c '%u' -- "$path")" == 0 ]] || return 1
      (( (8#$(stat -c '%a' -- "$path") & 8#022) == 0 )) || return 1
    fi
    [[ "$path" == / ]] && return 0
    path="$(dirname -- "$path")"
  done
}

install_realesrgan_native() {
  [[ "$INSTALL_BACKEND" == "true" ]] || return 0

  local binary="$AI_IMAGE_UPSCALE_BINARY" model_dir="$AI_IMAGE_UPSCALE_MODEL_DIR"
  local data path tmpdir archive staged sum name
  data="$(realpath -m -- "$RAG_CONTAINER_DATA_DIR")"
  for path in "$binary" "$model_dir"; do
    [[ "$path" == /* ]] || die "AI_IMAGE_UPSCALE_BINARY / AI_IMAGE_UPSCALE_MODEL_DIR は絶対パスで書く ($path)"
    case "$(realpath -m -- "$path")/" in
      "$data"/*) die "$path はデータディレクトリの中にある。realesrgan-ncnn-vulkan は root だけが書ける場所に置く (既定は /usr/local/lib/realesrgan-ncnn-vulkan。security-review-2026-10-06.md SR-43)" ;;
    esac
  done

  # The directories first, so that nobody but root can change what is
  # checked below once it has been checked.
  install -d -m 0755 -o root -g root "$(dirname "$binary")" "$model_dir"
  for path in "$(dirname "$binary")" "$model_dir"; do
    path_is_root_only "$path" || die "$path かその上のディレクトリに、root 以外も書ける (realesrgan-ncnn-vulkan は root だけが書ける場所に置く。security-review-2026-10-06.md SR-43)"
  done
  while read -r path; do
    if [[ -f "$path" && ! -L "$path" ]]; then
      chown root:root "$path"
      chmod go-w "$path"
    fi
  done < <(printf '%s\n' "$binary"; while read -r sum name; do printf '%s\n' "$model_dir/$name"; done <<<"$REALESRGAN_MODELS_SHA256")

  if realesrgan_installed_matches "$binary" "$model_dir"; then
    log "realesrgan-ncnn-vulkan already installed (sha256 checked)"
  else
    log "Installing realesrgan-ncnn-vulkan into $(dirname "$binary")"
    tmpdir="$(mktemp -d)"
    archive="$tmpdir/realesrgan-ncnn-vulkan.zip"
    staged="$tmpdir/staged"
    curl -fsSL \
      "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-ubuntu.zip" \
      -o "$archive"
    # Pinned to the release asset's hash (PA-181), and what comes out of it to
    # the hashes above.
    if ! printf '%s  %s\n' "$REALESRGAN_ZIP_SHA256" "$archive" | sha256sum --check --quiet --status -; then
      rm -rf "$tmpdir"
      die "realesrgan-ncnn-vulkan のアーカイブの sha256 が固定値と一致しません (取得先が変わったか、途中で書き換えられた)"
    fi
    python3 /opt/rag-system/scripts/setup/extract_realesrgan.py "$archive" "$staged/realesrgan-ncnn-vulkan" "$staged/models"
    chmod 0755 "$staged/realesrgan-ncnn-vulkan"
    if ! realesrgan_installed_matches "$staged/realesrgan-ncnn-vulkan" "$staged/models"; then
      rm -rf "$tmpdir"
      die "realesrgan-ncnn-vulkan のアーカイブの中身が固定の sha256 と一致しません"
    fi
    install -m 0755 -o root -g root "$staged/realesrgan-ncnn-vulkan" "$binary"
    while read -r sum name; do
      install -m 0644 -o root -g root "$staged/models/$name" "$model_dir/$name"
    done <<<"$REALESRGAN_MODELS_SHA256"
    rm -rf "$tmpdir"
    realesrgan_installed_matches "$binary" "$model_dir" || die "realesrgan-ncnn-vulkan was not installed at $binary"
  fi

  # An earlier setup's copy in the data directory: nothing runs it any more,
  # and a binary left where others may write invites pointing the setting
  # back at it.
  rm -rf "$RAG_CONTAINER_DATA_DIR/tools/realesrgan-ncnn-vulkan"
  rmdir "$RAG_CONTAINER_DATA_DIR/tools" 2>/dev/null || true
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

# Ollama comes from the release tarball of a fixed version, checked against
# its sha256 (security-review-2026-10-06.md SR-80), instead of piping
# ollama.com/install.sh into sh as root with whatever version was newest.
# What install.sh did besides unpacking is done here: the ollama user and its
# groups, the unit, and the ROCm runners on a machine with an AMD GPU. Its
# NVIDIA driver install is left out: in the container the driver comes from
# the host. To move to another version: docs/setup.md (固定した版とハッシュの更新).
PINNED_OLLAMA_VERSION=0.34.2
declare -A PINNED_OLLAMA_SHA256=(
  [amd64]=e155b83589986d2c581fdbf1381ea3ebdb16549883679cd5a0627f7cdc05b12b
  [arm64]=8edcfe99eb7546d9422cfa8297d341dcd50e090e192ce1a8092a6ab6d182867b
  [amd64-rocm]=0bcad4a1908e4beba8de87bdc7af6476ea3ff8f57d10d218dadaf2b5ab0ebde9
)

# install.sh's test for an AMD GPU (vendor 1002), plus the ROCm device node.
ollama_has_amd_gpu() {
  [[ -e /dev/kfd ]] && return 0
  command -v lspci >/dev/null 2>&1 && lspci -d '1002:' 2>/dev/null | grep -q 'AMD'
}

# Download, check and unpack the tarballs ($2...) of version $1 into
# /usr/local, in place of what is there (as install.sh did: the old runners go).
install_ollama_tarballs() {
  local version="$1" flavor tmp archive
  shift
  # Not /tmp: that is a RAM-backed tmpfs here, and a tarball is 1-1.5 GB.
  tmp="$(mktemp -d /var/tmp/ollama-install.XXXXXX)"
  archive="$tmp/ollama.tar.zst"
  mkdir -p "$tmp/root"
  for flavor in "$@"; do
    log "Downloading Ollama $version (ollama-linux-${flavor}.tar.zst)"
    if ! curl -fL --retry 3 --no-progress-meter -o "$archive" \
      "https://github.com/ollama/ollama/releases/download/v${version}/ollama-linux-${flavor}.tar.zst"; then
      rm -rf "$tmp"
      die "Ollama のアーカイブ (ollama-linux-${flavor}.tar.zst) を取得できません"
    fi
    if ! printf '%s  %s\n' "${PINNED_OLLAMA_SHA256[$flavor]}" "$archive" | sha256sum --check --quiet --status -; then
      rm -rf "$tmp"
      die "Ollama のアーカイブ (ollama-linux-${flavor}.tar.zst) の sha256 が固定値と一致しません (取得先が変わったか、途中で書き換えられた)"
    fi
    if ! tar --zstd --no-same-owner -xf "$archive" -C "$tmp/root"; then
      rm -rf "$tmp"
      die "Ollama のアーカイブ (ollama-linux-${flavor}.tar.zst) を展開できません"
    fi
    rm -f "$archive"
  done
  if [[ ! -x "$tmp/root/bin/ollama" || ! -d "$tmp/root/lib/ollama" ]]; then
    rm -rf "$tmp"
    die "Ollama のアーカイブに bin/ollama と lib/ollama がありません"
  fi
  install -d -m 0755 /usr/local/bin /usr/local/lib
  rm -rf /usr/local/lib/ollama
  mv "$tmp/root/lib/ollama" /usr/local/lib/ollama
  mv -f "$tmp/root/bin/ollama" /usr/local/bin/ollama
  rm -rf "$tmp"
}

install_ollama() {
  [[ "$INSTALL_OLLAMA" == "true" ]] || return 0
  local version="${OLLAMA_VERSION:-$PINNED_OLLAMA_VERSION}" arch
  [[ "$version" == "$PINNED_OLLAMA_VERSION" ]] ||
    die "OLLAMA_VERSION=$version は sha256 を固定していない版です (固定してあるのは $PINNED_OLLAMA_VERSION)。版を変えるときは async-setup.sh の PINNED_OLLAMA_VERSION と PINNED_OLLAMA_SHA256 を更新します (docs/setup.md「固定した版とハッシュの更新」)"
  case "$(uname -m)" in
    x86_64) arch=amd64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) die "Ollama の対応していないアーキテクチャです: $(uname -m)" ;;
  esac
  local -a flavors=("$arch")
  if [[ "$arch" == amd64 ]] && ollama_has_amd_gpu; then
    flavors+=("amd64-rocm")
  fi
  [[ -f /etc/nv_tegra_release ]] &&
    log "WARNING: JetPack の追加の runner (install.sh が入れていたもの) は sha256 を固定していないので入れない"

  # The tarballs installed last time, by their hashes: an unchanged pin does
  # not download 1.5 GB again.
  local stamp=/usr/local/lib/ollama/.rag-system-tarballs want="$version" flavor
  for flavor in "${flavors[@]}"; do
    want+=" ${PINNED_OLLAMA_SHA256[$flavor]}"
  done
  if [[ -x /usr/local/bin/ollama && "$(cat "$stamp" 2>/dev/null)" == "$want" ]]; then
    log "Ollama $version already installed"
  else
    log "Installing native Ollama $version (${flavors[*]})"
    install_ollama_tarballs "$version" "${flavors[@]}"
    printf '%s\n' "$want" >"$stamp"
  fi

  if ! id ollama >/dev/null 2>&1; then
    useradd -r -s /bin/false -U -m -d /usr/share/ollama ollama
  fi
  local group
  for group in render video; do
    getent group "$group" >/dev/null 2>&1 && usermod -a -G "$group" ollama
  done
  # The unit install.sh wrote; the setup's settings go in the drop-in below.
  cat >/etc/systemd/system/ollama.service <<'EOF'
[Unit]
Description=Ollama Service
After=network-online.target

[Service]
ExecStart=/usr/local/bin/ollama serve
User=ollama
Group=ollama
Restart=always
RestartSec=3
Environment="PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

[Install]
WantedBy=default.target
EOF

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
  # The rag-ai units' sandbox (SR-16): Ollama decodes what the chat sends
  # it, images included, and sees every user's conversation. Writable: its
  # home (~/.ollama) and the models, bound back over the hidden data
  # directory (security-review-2026-10-07.md SC-25).
  cat >/etc/systemd/system/ollama.service.d/sandbox.conf <<EOF
[Service]
$(ai_unit_sandbox_lines /usr/share/ollama "$OLLAMA_MODELS" "" keep-pids)
EOF
  # What lies outside the data directory, hidden the same way (a drop-in the
  # backend writes again when storage is added).
  apply_storage_hide ollama

  # The guard goes in before Ollama starts (and Ollama will not start without
  # it): on a first setup the later write_systemd_services comes after this.
  write_loopback_guard
  start_loopback_guard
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
    local only=""
    if [[ "$service" == "ollama" ]]; then
      # Inference and pull only: with the AI token, the rest (create, copy,
      # delete, push, blobs) changed the models every chat and caption used
      # (security-review-2026-10-07.md SC-24).
      only="
            @not_served not path /api/version /api/tags /api/ps /api/show /api/chat /api/generate /api/embed /api/embeddings /api/pull /v1/models /v1/models/* /v1/chat/completions /v1/completions /v1/embeddings
            respond @not_served \"not served through the AI gateway\" 403"
    fi
    routes+="$(cat <<EOF

        # /${service}/api/... -> http://${upstream}/api/...
        handle_path /${service}/* {${only}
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
http://:${AI_GATEWAY_PORT}, http://:${CADDY_PROXY_PORT_AI} {
    route {
        @healthz path /healthz
        respond @healthz "ok" 200

        @unauthorized not header X-Internal-Token "${FS_AI_INTERNAL_API_TOKEN}"
        respond @unauthorized "invalid X-Internal-Token" 403
${routes}

        respond "unknown AI service" 404
    }
}
EOF
}

# Caddy が公開サイト (APP_SERVICE_PORT) から中継する経路。1 行 1 経路で
# "<パス> <行き先 backend|collabora> <本文の上限 (- は無し)>"。
# dev は Vite が同じ中継をする (vite.config.ts の server.proxy) ので、ここにだけ
# 抜けた経路は本番でだけ壊れる (PA-163: /api/google-drive が静的配信に落ちて 405)。
# scripts/check-proxy-routes.sh が CI でこの表と Vite の表を突き合わせる。
# 表の外: /share は本番だけ (frontend_handle。dev は Vite が SPA を返す)。
# /api/wopi は未認証で届くので、上限をバックエンドの BODY_LIMIT_FILE (1 GiB) にそろえる (SR-2)。
CADDY_PROXY_ROUTES=(
  "/api/fs backend -"
  "/api/auth backend 1MB"
  "/api/setup backend -"
  "/api/google-drive backend 1MB"
  "/api/v1/public backend 1MB"
  "/api/wopi backend 1GiB"
  "/dav backend -"
  "/pages backend 1MB"
  "/browser/dist/cool.html backend 1MB"
  "/browser collabora -"
  "/hosting collabora -"
  "/cool collabora -"
)

# Collabora (coolwsd) の入口のうち、公開サイトから届いてよいもの (許可リスト。
# security-review-2026-10-12.md SE-51・SE-52)。1 行 1 入口で "<メソッド (, 区切り)> <正規表現>"。
# 表に無い /browser・/hosting・/cool の要求は、coolwsd が何を持っていても 403 にする。
# 前は「危険な名前だけを 403 にする」拒否リストで、get-thumbnail が抜けていた。coolwsd は
# WOPI を通らずに文書を受ける REST (convert-to・get-thumbnail・extract-*・
# transform-document-structure・render-search-result) を送信元のアドレスでしか絞らず、
# Caddy と docker を通ると誰でも private に見える。拒否リストでは、版が上がって増えた入口も
# 自動で公開されるので、アプリが使うものだけを通す。
# 照合するのは、パーセント復号した後の、整理していない要求パス ({http.request.uri.path})。
# Caddy の path マッチャは整理した後のパスを見る一方、coolwsd には生のパスが渡る
# (/cool/convert-to/../ws は /cool/ws に整理されて拒否リストを抜ける。SE-52) ので使わない。
# 正規表現に { } を書かない (Caddy が置換の印と読む)。
# 入口は、dev の coolwsd (COLLABORA_IMAGE と同じ像) で表計算を読み取りで開き、書き出しと
# 画像の挿入まで試したときにクライアントが送ったものと、bundle.js・global.js の URL の組み立て:
#   WebSocket   GET       /cool/ws?WOPISrc=...
#   貼り付け     GET/POST  /cool/clipboard
#   画像の挿入   POST      /cool/<WOPISrc>/insertfile
#   書き出し     GET       /cool/<WOPISrc>/download/<id>
#   静的資材     GET       /browser/<版のハッシュ>/...  (cool.html だけは上の表でバックエンド)
#   死活         GET       /hosting/discovery  (バックエンドの /system/office-status)
# <WOPISrc> は encodeURIComponent した URL (復号すると http://host/api/wopi/files/<id>)。
# /hosting/capabilities・/cool/relateddocument・/cool/signature・/cool/status は、
# アプリが使わないので通さない。
CADDY_COLLABORA_ALLOWED=(
  'GET,HEAD ^/hosting/discovery$'
  'GET ^/cool/ws$'
  'GET,POST ^/cool/clipboard$'
  'POST ^/cool/https?://[A-Za-z0-9._:-]+/api/wopi/files/[A-Za-z0-9_-]+/insertfile$'
  'GET,HEAD ^/cool/https?://[A-Za-z0-9._:-]+/api/wopi/files/[A-Za-z0-9_-]+/download/[A-Za-z0-9_.~-]+$'
  'GET,HEAD ^/browser/[0-9a-f]+(/[A-Za-z0-9_@-][A-Za-z0-9_@.-]*)+$'
)

# 許可の中から取り除くもの (許可を先に評価せず、これを先に 403 にする)。
#   (^|/)[.]                      . と .. の段と、隠しファイル。coolwsd は整理しない
#   ^/browser/[0-9a-f]+/[Aa][Dd]..  管理画面 (admin/・admin-bundle.js・adminIntegratorSettings.html)。
#                                   大文字小文字を問わない (RE2 の (?i) は grep -E で検査できない)
CADDY_COLLABORA_DENIED=(
  '(^|/)[.]'
  '^/browser/[0-9a-f]+/[Aa][Dd][Mm][Ii][Nn]'
)

# CADDY_PROXY_ROUTES の 1 行を handle ブロックにする。呼び手が app_scheme /
# app_hostport / strip_client_auth_headers を用意する。経路ごとの違いはここの case だけ。
caddy_proxy_handle() {
  local path="$1" target="$2" limit="$3" body="" pre="" upstream_block
  if [[ "$limit" != "-" ]]; then
    body="        request_body {
            max_size ${limit}
        }
"
  fi
  case "$path" in
    /api/fs)
      pre="        uri replace /api/fs /api/v1/internal
"
      ;;
    /api/setup)
      # 初回セットアップは、サーバーの上 (か SSH のトンネル) から開いたときだけ。
      # LXD の proxy は PROXY protocol で本当の送信元を渡すので、外からは
      # 127.0.0.1 に見えない。ワンタイムトークン (setup.rs) と二重にかける (SR-7)。
      pre="        @setup_remote not remote_ip 127.0.0.1/32 ::1/128
        respond @setup_remote \"setup is only reachable from the server itself\" 403
"
      ;;
    /api/v1/public)
      # 未認証の入口なので本文は小さく (PA-13)。共有へのアップロードだけは
      # ファイルの中身なので外す (バックエンドがルートごとに上限を持つ)。
      body="        @public_small not path /api/v1/public/shares/*/upload
        request_body @public_small {
            max_size ${limit}
        }
"
      ;;
  esac
  if [[ "$target" == "collabora" ]]; then
    # Collabora (plain HTTP on loopback; no dedicated public port). Cookies are
    # stripped: Collabora never uses them (WOPI auth travels in access_token)
    # and oversized cookies (e.g. Authentik sessions, shared per-host across
    # ports) exceed coolwsd's header size limit, which makes it hang.
    # 通すのは CADDY_COLLABORA_ALLOWED の入口だけ。route は書いた順に評価され、
    # 許可を外した denied が先、最後の respond 403 が「表に無いもの」(SE-51・SE-52)。
    local family="${path#/}" proxy_headers="" rule methods regex denied="" n=0
    if [[ "$path" == "/cool" ]]; then
      # coolwsd (ssl.termination=true) validates the websocket Origin against
      # https://<Host>; normalize it so any public scheme/host works.
      proxy_headers="
                header_up Origin \"https://{http.request.hostport}\""
    fi
    proxy_headers+="
                header_up -Cookie"
    for regex in "${CADDY_COLLABORA_DENIED[@]}"; do
      denied+="${denied:+|}${regex}"
    done
    upstream_block="        route {
            @${family}_denied vars_regexp {http.request.uri.path} ${denied}
            respond @${family}_denied 403
"
    for rule in "${CADDY_COLLABORA_ALLOWED[@]}"; do
      methods="${rule%% *}"
      regex="${rule#* }"
      [[ "$regex" == "^${path}/"* || "$regex" == "^${path}\$" ]] || continue
      n=$((n + 1))
      upstream_block+="
            @${family}_${n} {
                method ${methods//,/ }
                vars_regexp {http.request.uri.path} ${regex}
            }
            reverse_proxy @${family}_${n} http://127.0.0.1:9980 {${proxy_headers}
            }
"
    done
    upstream_block+="
            respond 403
        }"
  elif [[ "$path" == "/browser/dist/cool.html" ]]; then
    # cool.html goes through the backend so WOPISrc and data-host get
    # rewritten for whatever host/scheme the browser is using; it reads the
    # request's own Host, so the forwarded headers are left to Caddy.
    upstream_block="        reverse_proxy 127.0.0.1:${FS_API_PORT} {
${strip_client_auth_headers}
        }"
  else
    upstream_block="        reverse_proxy 127.0.0.1:${FS_API_PORT} {
            header_up X-Forwarded-Proto ${app_scheme}
            header_up X-Forwarded-Host ${app_hostport}
${strip_client_auth_headers}
        }"
  fi
  printf '    handle %s* {\n%s%s%s\n    }\n\n' "$path" "$pre" "$body" "$upstream_block"
}

# Caddy's admin API listens on a Unix socket in a directory only the caddy
# user can enter (security-review-2026-10-06.md SR-42). By default it listens
# on localhost:2019 without authentication, so any process in the container
# (rag-ai, ollama, a user's code) could POST /load a config of its own for the
# public site, or read the AI gateway's token from GET /config/.
# `systemctl reload caddy` keeps working: its ExecReload runs `caddy reload`
# as the caddy user, which takes the admin address from the Caddyfile.
CADDY_ADMIN_SOCKET=/run/caddy/admin.sock

# /run/caddy comes from the unit (RuntimeDirectory, owned by User=caddy) and
# goes away when Caddy stops, taking a stale socket with it.
configure_caddy_admin_socket() {
  mkdir -p /etc/systemd/system/caddy.service.d
  cat >/etc/systemd/system/caddy.service.d/admin-socket.conf <<EOF
# GENERATED by rag-container-install.sh: the admin API's socket directory
# (${CADDY_ADMIN_SOCKET}, set in the Caddyfile's global options).
[Service]
RuntimeDirectory=caddy
RuntimeDirectoryMode=0700
EOF
  systemctl daemon-reload
}

# The Caddyfile can hold the AI gateway's token (ai_gateway_caddy_block), so
# only root and the caddy group (Caddy reads it as the caddy user) may read
# it (SR-42). The contents come on stdin.
write_caddyfile_contents() {
  install -m 0640 -o root -g caddy /dev/null /etc/caddy/Caddyfile
  cat >/etc/caddy/Caddyfile
}

# Reload Caddy after writing the Caddyfile. The first setup with the admin
# socket gets a failed reload (the running Caddy still listens on
# localhost:2019 and has no /run/caddy), and the restart starts it with both.
reload_caddy() {
  systemctl enable --now caddy
  systemctl reload caddy || systemctl restart caddy
}

# The ports Caddy has for the LXD proxy devices, next to the public ones (the
# host side holds the same numbers: CADDY_PROXY_PORT_* in configure_lxd_proxies'
# part of the script, and a test keeps the two together). A public port reads
# no PROXY header; these read one from 127.0.0.1, the address the devices
# connect from, and the guard (write_loopback_guard) lets only root connect to
# them (security-review-2026-10-10.md SD-89).
CADDY_PROXY_PORT_APP=18401
CADDY_PROXY_PORT_AUTH=18402
CADDY_PROXY_PORT_AI=18403

# The ports above that this node's Caddy has, one per line.
caddy_proxy_ports() {
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    printf '%s\n%s\n' "$CADDY_PROXY_PORT_APP" "$CADDY_PROXY_PORT_AUTH"
  fi
  if [[ "${AI_GATEWAY_ENABLED:-false}" == "true" ]]; then
    printf '%s\n' "$CADDY_PROXY_PORT_AI"
  fi
}

# Global options of every Caddyfile the setup writes (PA-164). The LXD proxy
# devices connect to Caddy from 127.0.0.1 and send a PROXY protocol header
# with the real client address (configure_lxd_proxies); Caddy takes the
# address from it, so X-Forwarded-For and the backend's per-client limits
# (client_ip) see the client instead of 127.0.0.1 for everyone. Only the
# ports of caddy_proxy_ports read the header, and only from 127.0.0.1. On the
# public ports 127.0.0.1 is anyone on this host: a local process that put a
# header in front of its request named whatever client address it liked, and
# so started every per-client limit over (SD-89). There the header is not read
# (the request is refused as malformed).
caddy_global_options() {
  caddy list-modules 2>/dev/null | grep -qx 'caddy.listeners.proxy_protocol' ||
    die "この Caddy ($(caddy version 2>/dev/null | awk '{print $1}')) には proxy_protocol の listener wrapper がありません (2.7 以降が要る。Caddy の apt リポジトリから入れる: ensure_caddy_repo)"
  local port
  printf '{\n    admin unix/%s\n' "${CADDY_ADMIN_SOCKET}"
  while read -r port; do
    [[ -n "$port" ]] || continue
    printf '    servers :%s {\n        listener_wrappers {\n            proxy_protocol {\n                allow 127.0.0.1/32\n            }\n        }\n    }\n' "$port"
  done < <(caddy_proxy_ports)
  printf '}\n'
}

# The app's pages may run scripts from this server only, so a script injected
# into the page (an XSS) does not run (spa-csp-2026-10-05.md). The backend sends
# the same value with the /share page (api/shares.rs SPA_CONTENT_SECURITY_POLICY);
# a test there holds the two together.
SPA_CONTENT_SECURITY_POLICY="script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'"
# The page the HTML "Run scripts" and .tsx previews run in (public/preview-frame.js):
# the reader's own document, inline scripts and all, so not the app's policy but
# always a sandbox (an opaque origin, whoever frames it).
PREVIEW_FRAME_CONTENT_SECURITY_POLICY="sandbox allow-scripts allow-popups"
# The worker the STEP viewer meshes in (stepImport.worker.ts): the CAD kernel's
# glue builds functions with eval. A worker runs under its own script's policy,
# not the page's, so eval is allowed there and nowhere else.
STEP_WORKER_CONTENT_SECURITY_POLICY="script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'self'"
# The page the .swf preview plays in (public/swf-frame.html): Ruffle sends a
# movie's requests through the page's fetch whatever its own settings say, so
# it runs in a sandbox (an opaque origin: no session, unreadable answers) and
# may fetch nothing but this server's files (SC-1). The page carries the same
# policy, less the sandbox, in a meta for the dev server; a test holds the two
# together (swfFrame.test.ts).
SWF_FRAME_CONTENT_SECURITY_POLICY="sandbox allow-scripts; default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; style-src 'unsafe-inline'; img-src blob: data:; media-src blob: data:; font-src data:; base-uri 'none'; form-action 'none'"

# The Netron viewer (public/netron, vendored; netron-hardening.patch keeps the
# model's strings out of innerHTML). It runs on the app's origin and shows what
# a model file says, so it fetches and frames nothing but this server's files
# and data: / blob: images (its own SVG export). The inline <style> and style
# attributes of its page need 'unsafe-inline'. The page carries the same policy
# in a meta, for the dev server; a test holds the two together
# (netronSinks.test.ts). A model's https image in a description is not shown
# (security-review-2026-10-12.md SE-47).
NETRON_CONTENT_SECURITY_POLICY="default-src 'self'; script-src 'self'; connect-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'"

# Files of the frontend served under a policy other than the app's: "<path>
# <variable holding the policy, or - for none>". The separate apps (v86,
# EmulatorJS, Scratch, Netron) bring their own scripts and are left as they
# are; the preview frames and the STEP worker have policies of their own. Each
# is a handle of its own with no fallback, so a missing file there is a 404.
# Under one handle with the app's try_files, a missing path was rewritten to
# /index.html after its header had already been chosen by the original path,
# and the app went out without its policy (SC-23).
FRONTEND_OWN_POLICY_FILES=(
  "/preview-frame.html PREVIEW_FRAME_CONTENT_SECURITY_POLICY"
  "/swf-frame.html SWF_FRAME_CONTENT_SECURITY_POLICY"
  "/assets/stepImport.worker-* STEP_WORKER_CONTENT_SECURITY_POLICY"
  "/v86.html -"
  "/lib/v86/* -"
  "/emulator.html -"
  "/emulatorjs/* -"
  "/libs/scratch/* -"
  "/netron/* NETRON_CONTENT_SECURITY_POLICY"
)

# The handles for FRONTEND_OWN_POLICY_FILES.
frontend_own_policy_handles() {
  local entry path policy_var
  for entry in "${FRONTEND_OWN_POLICY_FILES[@]}"; do
    read -r path policy_var <<<"$entry"
    printf '    handle %s {\n        root * %s/current\n' "$path" "$FRONTEND_STATE_DIR"
    if [[ "$policy_var" != "-" ]]; then
      printf '        header Content-Security-Policy "%s"\n' "${!policy_var}"
    fi
    printf '        file_server\n    }\n\n'
  done
}

write_caddyfile() {
  local gateway_block="" global_options
  # die inside $(...) only ends the subshell, and run_timed_step runs this
  # with errexit off, so stop explicitly.
  global_options="$(caddy_global_options)" || return 1
  if [[ "${AI_GATEWAY_ENABLED:-false}" == "true" ]]; then
    gateway_block="$(ai_gateway_caddy_block)"
  fi
  configure_caddy_admin_socket
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    log "Writing Caddy AI gateway (AI node: no app/auth sites)"
    printf '%s\n%s\n' "$global_options" "$gateway_block" | write_caddyfile_contents
    reload_caddy
    return 0
  fi
  log "Writing Caddy reverse proxy"
  local app_hostport app_scheme auth_hostport auth_scheme frontend_handle
  # 内部トークンは「どの uid にもなりすませる万能鍵」で、X-User-ID / X-User-Is-Admin
  # はバックエンドが認証済み uid を載せるヘッダ。どれもクライアントが送ってよい
  # ものではないので、公開サイトを通る要求からは必ず剥がす。
  # バックエンド側の送信元ガードとの二重防御。
  local strip_client_auth_headers
  strip_client_auth_headers='            header_up -X-Internal-Token
            header_up -X-User-ID
            header_up -X-User-Is-Admin'
  # Caddy の中継の印。バックエンドはこれを持つ要求の X-Forwarded-For だけを
  # 送信元として信じ、ほかは TCP の相手を使う (SC-31)。header_up はクライアントが
  # 同じ名前で送った値を置き換える。
  strip_client_auth_headers+="
            header_up X-Rag-Proxy \"${FS_PROXY_SECRET:?FS_PROXY_SECRET is not set}\""
  app_hostport="$(url_hostport "$APP_PUBLIC_URL")"
  app_scheme="$(url_scheme "$APP_PUBLIC_URL")"
  auth_hostport="$(url_hostport "$AUTHENTIK_PUBLIC_URL")"
  auth_scheme="$(url_scheme "$AUTHENTIK_PUBLIC_URL")"
  local proxy_handles="" route
  for route in "${CADDY_PROXY_ROUTES[@]}"; do
    # shellcheck disable=SC2086 # the row is "<path> <target> <limit>"
    proxy_handles+="$(caddy_proxy_handle $route)"$'\n\n'
  done
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    frontend_handle="$(cat <<EOF
    handle {
        reverse_proxy 127.0.0.1:${DEV_FRONTEND_PORT}
    }
EOF
)"
  else
    frontend_handle="$(caddy_proxy_handle /share backend -)

$(frontend_own_policy_handles)
$(cat <<EOF
    # Everything else is the app, or index.html in its place: the policy goes
    # on whatever this handle serves, with no matcher to judge it by the path
    # before the rewrite (SC-23).
    handle {
        root * ${FRONTEND_STATE_DIR}/current
        header Content-Security-Policy "${SPA_CONTENT_SECURITY_POLICY}"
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
  write_caddyfile_contents <<EOF
${global_options}

http://:${APP_SERVICE_PORT}, http://:${CADDY_PROXY_PORT_APP} {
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

    # The .tsx preview imports its React runtime from an opaque-origin
    # (sandboxed) frame, and module scripts are always fetched in CORS mode
    # (PA-176; vite.config.ts sends the same header in dev).
    header /libs/tsx-preview/* Access-Control-Allow-Origin *
    # Ruffle's wasm, read from the .swf preview's opaque-origin frame (SC-1;
    # vite.config.ts sends the same header in dev).
    header /libs/ruffle/* Access-Control-Allow-Origin *

    handle /api/v1/internal* {
        respond 404
    }

    handle /api/ai* {
        respond 404
    }

${proxy_handles}

${frontend_handle}
}

http://:${AUTHENTIK_SERVICE_PORT}, http://:${CADDY_PROXY_PORT_AUTH} {
    reverse_proxy 127.0.0.1:9000 {
        header_up Host ${auth_hostport}
        header_up X-Forwarded-Proto ${auth_scheme}
        header_up X-Forwarded-Host ${auth_hostport}
    }
}
${gateway_block}
EOF
  reload_caddy
}

# The processes that parse files the users uploaded (OCR / face / CLIP, the
# whisper service, the embedding server and the index worker) run as users of
# their own instead of root (PA-178). None of them opens a database or the
# storage pool: files reach them over HTTP. The index worker holds the full
# token (FS_INTERNAL_API_TOKEN) and runs as rag-index, the rest as rag-ai
# (security-review-2026-10-06.md SR-37): a process can read the environment
# (/proc/<pid>/environ) of any other process of its uid, ProtectProc= or not,
# so while the index worker was rag-ai too, an AI service that fell to a
# crafted file had the token. What they write is their HOME (model caches,
# LibreOffice's profile), $RAG_CONTAINER_DATA_DIR/tmp/{index,whisper},
# logs/native, logs/native-index and /run/rag-system/native-backends.
RAG_AI_USER=rag-ai
RAG_AI_HOME=/var/lib/rag-ai
RAG_INDEX_USER=rag-index
RAG_INDEX_HOME=/var/lib/rag-index
# The Whisper service's own port (whisper-server's is picked at random).
WHISPER_SERVICE_PORT=8604

ensure_service_user() {  # <user> <home>
  if ! id "$1" >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$2" --shell /usr/sbin/nologin "$1"
  fi
}

# The user the backend runs its converters as: ffmpeg, ffprobe, ImageMagick,
# exiftool, heif-thumbnailer, JxrDecApp, rsvg-convert, realesrgan-ncnn-vulkan
# and yt-dlp (apps/backend-rs/src/common/converter.rs,
# security-review-2026-10-06.md SR-44). The backend is root and starts them on
# whatever was uploaded. As this user they cannot open the data directory
# (root's, 0700) and are handed the files as descriptors. No login and no
# home: a converter's HOME is its workspace, a directory the backend makes
# under RAG_CONVERT_WORKSPACES (root's 0711) and gives this user (0700).
# video / render for a GPU whose device nodes are not 0666 (the LXD ones are,
# ensure_lxd_gpu_device). The names are fixed in the backend too (a test
# compares them).
RAG_CONVERT_USER=rag-convert
RAG_CONVERT_WORKSPACES=/var/lib/rag-convert

# The group that may connect to the converter broker's socket (rag-convert.socket,
# mode 0660): rag-index and rag-ai, the two that call it. Open to every local
# user, the socket let any of them hold its 32 connections and stop the
# conversions of every document (security-review-2026-10-10.md SD-16). The name
# is fixed in the backend too (common/convert_broker.rs; a test compares it).
RAG_CONVERT_CLIENTS_GROUP=rag-convert-clients

ensure_convert_clients_group() {
  getent group "$RAG_CONVERT_CLIENTS_GROUP" >/dev/null 2>&1 || groupadd --system "$RAG_CONVERT_CLIENTS_GROUP"
  usermod -a -G "$RAG_CONVERT_CLIENTS_GROUP" "$RAG_AI_USER"
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    usermod -a -G "$RAG_CONVERT_CLIENTS_GROUP" "$RAG_INDEX_USER"
  fi
}

# The user stdio MCP servers run as (security-review-2026-10-07.md SC-60): the
# backend is root, and starts them through setpriv as this user, with its own
# home for what npx and the servers keep. The name and the home are fixed in
# the backend too (ai_chat/mcp.rs; a test compares them).
RAG_MCP_USER=rag-mcp
RAG_MCP_HOME=/var/lib/rag-mcp

ensure_mcp_user() {
  if ! id "$RAG_MCP_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir "$RAG_MCP_HOME" --shell /usr/sbin/nologin "$RAG_MCP_USER"
  fi
  install -d -o "$RAG_MCP_USER" -g "$RAG_MCP_USER" -m 0700 "$RAG_MCP_HOME"
}

# dev only: the user the Vite dev server runs as (security-review-2026-10-07.md
# SC-79). The source tree is the host's repository, writable by the
# container's uid 1000; root ran pnpm and Vite from it.
RAG_FRONTEND_DEV_USER=rag-frontend-dev

ensure_frontend_dev_user() {
  if ! id "$RAG_FRONTEND_DEV_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$RAG_FRONTEND_DEV_USER"
  fi
}

# dev only: the user that builds what the tree holds (the Python environment of
# the AI workers and the backend with cargo) in place of root. The tree is the
# host's repository, which the container's uid 1000 can write, and a build
# script, a proc-macro or a setup script in it ran as root
# (security-review-2026-10-10.md SD-93). It owns the build outputs and its own
# home; the tree only reads. Its home is under the dev state directory, as the
# venv and the cargo target are. configure_dev_runtime and build_dev_backend
# (the host's script, run inside the container) switch to it with setpriv.
RAG_DEV_BUILD_USER=rag-dev-build
RAG_DEV_BUILD_HOME=/var/lib/rag-system/dev/build-home

ensure_dev_build_user() {
  if ! id "$RAG_DEV_BUILD_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir "$RAG_DEV_BUILD_HOME" --shell /usr/sbin/nologin "$RAG_DEV_BUILD_USER"
  fi
  # root touches only the home itself (its parent is root's). What is inside
  # is the user's, so the temporary directory is made as that user: an
  # `install -d` as root would follow a link the user put there.
  install -d -o "$RAG_DEV_BUILD_USER" -g "$RAG_DEV_BUILD_USER" -m 0700 "$RAG_DEV_BUILD_HOME"
  setpriv --reuid="$RAG_DEV_BUILD_USER" --regid="$RAG_DEV_BUILD_USER" --init-groups --no-new-privs -- \
    mkdir -p -m 0700 "$RAG_DEV_BUILD_HOME/tmp"
}

ensure_converter_user() {
  local group
  if ! id "$RAG_CONVERT_USER" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$RAG_CONVERT_USER"
  fi
  for group in video render; do
    if getent group "$group" >/dev/null 2>&1; then
      usermod -a -G "$group" "$RAG_CONVERT_USER"
    fi
  done
  install -d -o root -g root -m 0711 "$RAG_CONVERT_WORKSPACES"
}

# A directory of one of these users under the data directory: 0700 and theirs,
# with whatever an earlier run (as another user) left in it.
service_work_dir() {  # <user> <path under the data directory>
  local path="$RAG_CONTAINER_DATA_DIR/$2"
  install -d -o "$1" -g "$1" -m 0700 "$path"
  chown -R "$1:$1" "$path"
}

ensure_ai_service_user() {
  ensure_service_user "$RAG_AI_USER" "$RAG_AI_HOME"
  install -d -m 0750 -o "$RAG_AI_USER" -g "$RAG_AI_USER" "$RAG_AI_HOME"
  # Model caches downloaded while the services ran as root move over once,
  # so the switch does not download them again (several GB).
  local cache
  for cache in .cache/huggingface .insightface; do
    if [[ -d "/root/$cache" && ! -e "$RAG_AI_HOME/$cache" ]]; then
      log "Moving /root/$cache to $RAG_AI_HOME/$cache"
      mkdir -p "$(dirname "$RAG_AI_HOME/$cache")"
      mv "/root/$cache" "$RAG_AI_HOME/$cache"
    fi
  done
  chown -R "$RAG_AI_USER:$RAG_AI_USER" "$RAG_AI_HOME"
  service_work_dir "$RAG_AI_USER" tmp/whisper
  service_work_dir "$RAG_AI_USER" logs/native
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    ensure_service_user "$RAG_INDEX_USER" "$RAG_INDEX_HOME"
    install -d -m 0700 -o "$RAG_INDEX_USER" -g "$RAG_INDEX_USER" "$RAG_INDEX_HOME"
    # The worker ran as rag-ai before, so its scratch directory changes hands.
    # Its whisper.cpp log (the rare run of whisper-cli in the worker itself)
    # gets a directory of its own, bound over logs/native in its unit: in a
    # directory rag-ai can write, rag-ai could plant a symlink for the worker
    # to append through.
    service_work_dir "$RAG_INDEX_USER" tmp/index
    service_work_dir "$RAG_INDEX_USER" logs/native-index
  fi
  # Backend-selection state the backend (root) shares with these processes.
  # The index worker only reads it (o+rx).
  cat >/etc/tmpfiles.d/rag-system.conf <<EOF
d /run/rag-system 0755 root root -
d /run/rag-system/native-backends 0775 root ${RAG_AI_USER} -
d /run/rag-system/native-backends/llama 0775 ${RAG_AI_USER} ${RAG_AI_USER} -
d /run/rag-system/native-backends/whisper 0775 ${RAG_AI_USER} ${RAG_AI_USER} -
EOF
  systemd-tmpfiles --create /etc/tmpfiles.d/rag-system.conf
  # The two users above, in the group of the converter broker's socket. A
  # service picks the group up when it starts (the restarts below).
  ensure_convert_clients_group
}

# tmp/ and logs/ hold the rag-ai / rag-index units' directories, which systemd
# binds into their otherwise empty data directory (ai_unit_sandbox_lines), so
# those users never walk tmp/ or logs/ themselves; root's work there (uploads,
# conversions, the chat's files, ai_chat_trace.log) is nobody else's
# (security-review-2026-10-06.md SR-16). Narrowed only once the units are
# rewritten: the units of an earlier setup reach their directories through
# these.
secure_data_work_dirs() {
  local sub
  for sub in tmp logs; do
    install -d -o root -g root -m 0700 "$RAG_CONTAINER_DATA_DIR/$sub"
  done
}

# The data mount's top directory is the host's RAG_DATA_DIR, the same inode,
# so its mode is what the host's other users get (security-review-2026-10-06.md
# SR-41). Everything under it is written 0755/0644, so a host account could
# read every user's files, metadata.db and Qdrant's data. Only root may list
# it. ollama opens its models under it, so an ACL names it and lets it pass
# (x) without listing it. Docker's services get their directories as bind
# mounts, and systemd binds the rag-ai / rag-index units' directories into an
# empty data directory of their own (SR-16), so none of them walks this one.
# Runs once ollama exists (install_ollama in the parallel phase); the host side
# (claim_data_mount_root) has already made the directory root's.
secure_data_mount_top() {
  local dir="$RAG_CONTAINER_DATA_DIR" acl="u::rwx,g::---,o::---" named=false
  # Data kept in LXD's storage is out of the host users' reach.
  mountpoint -q "$dir" || return 0
  chown 0:0 "$dir" || die "$dir を root の物にできない (claim_data_mount_root はホストで済んだはず)"
  if id -u ollama >/dev/null 2>&1; then
    acl+=",u:ollama:x,m::x"
    named=true
  fi
  chmod 0700 "$dir" || die "$dir を 0700 にできない"
  # --set replaces the whole ACL (a user dropped since the last setup, rag-ai
  # among them, loses its entry) and -k drops a default ACL someone put on the
  # host directory.
  if ! setfacl -k --set "$acl" "$dir" && [[ "$named" == "true" ]]; then
    chmod 0711 "$dir"
    log "WARNING: $dir に ACL を付けられないので 0711 にした (ファイルシステムが POSIX ACL に対応していない。ZFS なら acltype=posixacl)。ホストのほかの利用者は、名前を知っているパス (files/・metadata/ など) を開ける"
  fi
}

# User= lines for those units. The GPU nodes are 0666 (ensure_lxd_gpu_device);
# video / render are added for devices passed in some other way.
ai_service_user_lines() {  # <user>
  local groups="" group
  for group in video render; do
    getent group "$group" >/dev/null 2>&1 && groups+="${groups:+ }$group"
  done
  printf 'User=%s\nGroup=%s\n' "$1" "$1"
  [[ -n "$groups" ]] && printf 'SupplementaryGroups=%s\n' "$groups"
  return 0
}

# True when a unit may hide <path>: a plain absolute path (systemd splits these
# settings on blanks, and reads ':' and '%' itself) that neither is nor holds
# anything the units run from or write to.
unit_may_hide() {
  local path="$1" needed
  [[ "$path" =~ ^/[A-Za-z0-9._@+/-]+$ ]] || return 1
  for needed in "$RAG_CONTAINER_DATA_DIR" /opt/rag-system "$RAG_STATE_DIR" "$RAG_AI_HOME" \
    "$RAG_INDEX_HOME" /run /usr /etc /bin /sbin /lib /lib64 /proc /sys /dev /tmp /var/tmp; do
    [[ "$needed" == "$path" || "$needed" == "$path"/* ]] && return 1
  done
  return 0
}

# Storage and databases that FS_BACKENDS and FS_SYSTEM_CONFIG_DB put outside
# the data directory, one per line: "d <directory>" for a backend's directory,
# a pool or a cache, "f <file>" for a database (with its -wal / -shm /
# -journal).
storage_paths_outside_data_dir() {
  python3 - "${FS_BACKENDS:-[]}" "${FS_SYSTEM_CONFIG_DB:-}" "$RAG_CONTAINER_DATA_DIR" <<'PY'
import json, os, sys

data = os.path.normpath(sys.argv[3])
found = []


def add(path, database=False):
    if not isinstance(path, str) or not os.path.isabs(path):
        return
    path = os.path.normpath(path)
    if path == data or path.startswith(data + "/"):
        return
    if database:
        found.extend(("f", path + suffix) for suffix in ("", "-wal", "-shm", "-journal"))
    else:
        found.append(("d", path))


try:
    backends = json.loads(sys.argv[1] or "[]")
except ValueError:
    backends = []
for backend in backends if isinstance(backends, list) else []:
    if not isinstance(backend, dict):
        continue
    add(backend.get("path"))
    add(backend.get("db_connection"), database=True)
    add(backend.get("google_cache_dir"))
    for pool in backend.get("storage_pools") or []:
        if isinstance(pool, dict):
            add(pool.get("path"))
config_db = sys.argv[2]
add(config_db, database=True)
if os.path.isabs(config_db):
    # Beside the settings DB the backend keeps runtime_metadata.db.
    add(os.path.join(os.path.dirname(config_db), "runtime_metadata.db"), database=True)
for kind, path in dict.fromkeys(found):
    print(kind, path)
PY
}

# The sandbox of the rag-ai / rag-index units (security-review-2026-10-06.md
# SR-16). ProtectSystem=strict leaves them their HOME and the paths given here.
# The data directory is an empty read-only tmpfs with only the directories the
# process writes bound into it, so the storage pool, metadata.db, the settings
# DB and Qdrant's data are not there at all, whatever modes the backend gave
# them. What lies outside the data directory is hidden by the drop-in
# storage-hide.conf (ai_unit_hide_lines), not here: it changes when the admin
# adds storage, and the backend writes that file again then
# (apply_storage_hide).
# ProtectProc=invisible hides other users' processes; between processes of one
# uid it does nothing (SR-37 gives the index worker a user of its own). The
# units of rag-ai (the parsers of uploaded files, Whisper and the embedding
# server) share one uid, so each has a PID namespace of its own (PrivatePIDs=yes,
# systemd 257: require_private_pids): a taken-over parser sees no other unit's
# process, cannot signal llama-server and take 127.0.0.1:6900 before systemd
# starts it again (security-review-2026-10-12.md SE-38). Only the caller that
# passes keep-pids as the fourth argument keeps the host's: Ollama's drop-in,
# which a user of its own needs no namespace for and which is written before
# the version is checked.
ai_unit_sandbox_lines() {  # <home> <BindPaths= value, or ""> <more ReadWritePaths=, or ""> [keep-pids]
  local home="$1" binds="$2" writable="$3" pids="${4:-}"
  printf '%s\n' NoNewPrivileges=yes PrivateTmp=yes ProtectSystem=strict ProtectProc=invisible
  [[ "$pids" == "keep-pids" ]] || printf '%s\n' PrivatePIDs=yes
  # What these units run parses files that anyone could have made (OCR, face,
  # CLIP, whisper.cpp, the embedding server). A taken-over parser had the whole
  # of the kernel's system calls and could make itself a user namespace: now
  # the calls of a service (@system-service: no mount, no ptrace, no bpf, no
  # perf, no module, no reboot), none in another architecture, and no new
  # namespace; a refused call is an error, not a kill (security-review-2026-10-10.md
  # SD-61). Tried in rag-system-dev on its GPU (CLIP, face, OCR, whisper.cpp
  # and the embedding server, all on CUDA).
  printf '%s\n' SystemCallFilter=@system-service SystemCallErrorNumber=EPERM SystemCallArchitectures=native RestrictNamespaces=yes
  printf 'ReadWritePaths=%s\n' "$home${writable:+ $writable}"
  printf 'TemporaryFileSystem=%s:ro\n' "$RAG_CONTAINER_DATA_DIR"
  [[ -n "$binds" ]] && printf 'BindPaths=%s\n' "$binds"
  return 0
}

# True when a unit may hide the directory <path> as a whole, which only a place
# in the table below may be: where storage is put (a mount, a disk, a share,
# a home), not the system's own directories. It may be hidden (unit_may_hide),
# it is not inside what the units run from or write to either, it is there
# (systemd makes a mount point that is missing, on the host's disk), and it is
# in one of these.
unit_may_hide_parent() {
  local path="$1" needed place
  unit_may_hide "$path" && [[ -d "$path" ]] || return 1
  for needed in "$RAG_CONTAINER_DATA_DIR" /opt/rag-system "$RAG_STATE_DIR" "$RAG_AI_HOME" \
    "$RAG_INDEX_HOME" /run /usr /etc /bin /sbin /lib /lib64 /proc /sys /dev /tmp /var/tmp; do
    [[ "$path" == "$needed"/* ]] && return 1
  done
  # (RAG_STORAGE_HIDE_PLACES replaces the table: the test of this function.)
  for place in ${RAG_STORAGE_HIDE_PLACES:-/mnt /media /srv /data /storage /home}; do
    [[ "$path" == "$place" || "$path" == "$place"/* ]] && return 0
  done
  return 1
}

# The lines of storage-hide.conf: what lies outside the data directory, out of
# the AI units' sight. The FUSE mount's parent; the storage set elsewhere
# (FS_BACKENDS, FS_SYSTEM_CONFIG_DB), by the directory that holds it, which a
# place the table allows (unit_may_hide_parent) hides whole, so that storage
# put beside it later is hidden too (security-review-2026-10-10.md SD-54), else
# by its own name; a database by its own name. One that cannot be hidden at all
# is said so. Worked out once for all the units.
ai_unit_hide_lines() {
  local mount_point="${FS_MOUNT_POINT:-/mnt/rag}" mount_parent entry kind path parent line pass
  local -a covered=() entries=()
  mount_parent="$(dirname "$mount_point")"
  if [[ "$mount_point" == "$RAG_CONTAINER_DATA_DIR"/* ]]; then
    :
  elif unit_may_hide "$mount_parent"; then
    printf 'TemporaryFileSystem=%s:ro\n' "$mount_parent"
    covered+=("$mount_parent")
  else
    log "WARNING: FS_MOUNT_POINT の親 ($mount_parent) は隠せないので、AI のサービスから FUSE のマウントが見える" >&2
  fi
  mapfile -t entries < <(storage_paths_outside_data_dir)
  # The directories first, so that a database file inside one that is hidden
  # whole is not named again.
  for pass in d f; do
    for entry in "${entries[@]}"; do
      kind="${entry%% *}"
      path="${entry#* }"
      [[ "$kind" == "$pass" ]] || continue
      # Under a directory that is hidden whole already.
      for parent in "${covered[@]}"; do
        [[ "$path" == "$parent" || "$path" == "$parent"/* ]] && continue 2
      done
      parent="$(dirname "$path")"
      if [[ "$kind" == d ]] && unit_may_hide_parent "$parent"; then
        line="TemporaryFileSystem=${parent}:ro"
        covered+=("$parent")
      elif unit_may_hide "$path"; then
        line="InaccessiblePaths=-${path}"
      else
        log "WARNING: $path は AI のサービスから隠せない (サービスが使う場所を含むか、systemd が読めない文字がある)" >&2
        continue
      fi
      printf '%s\n' "$line"
    done
  done
  return 0
}

# The units that hide the storage (ai_unit_hide_lines): Ollama, the embedding
# server, the index worker, the AI services and the converter broker's run.
# One that this host does not have (an AI node has no index worker) is left out
# when the files are written.
ai_hiding_units() {
  printf '%s\n' ollama rag-llama-embedding rag-index-worker rag-yomitoku rag-face rag-clip rag-whisper 'rag-convert@'
}

# Write storage-hide.conf (a drop-in) for each of those units, or for the ones
# named. With --restart, a unit whose file changed and that is running is
# restarted: systemd reads a drop-in when it starts the unit, so storage the
# admin adds to the settings is hidden from the AI units only then. The
# broker's run starts anew each time, and needs none. Run by the setup, and by
# the backend whenever its settings are saved or it starts
# (/usr/local/lib/rag-system/apply-storage-hide, install_storage_hide_tool),
# from the same functions.
apply_storage_hide() {  # [--restart] [unit...]
  local restart=false
  if [[ "${1:-}" == "--restart" ]]; then
    restart=true
    shift
  fi
  (
    flock 9
    apply_storage_hide_locked "$restart" "$@"
  ) 9>"${RAG_STORAGE_HIDE_LOCK:-/run/rag-storage-hide.lock}"
}

apply_storage_hide_locked() {  # <restart: true|false> [unit...]
  local restart="$1" unit_dir="${RAG_UNIT_DIR:-/etc/systemd/system}" hide unit conf new
  shift
  local -a units=("$@") changed=()
  [[ ${#units[@]} -gt 0 ]] || mapfile -t units < <(ai_hiding_units)
  hide="$(ai_unit_hide_lines)"
  new="[Service]"$'\n'"${hide:+$hide$'\n'}"
  for unit in "${units[@]}"; do
    [[ -e "$unit_dir/$unit.service" ]] || continue
    conf="$unit_dir/$unit.service.d/storage-hide.conf"
    if [[ -f "$conf" && "$(cat "$conf"; echo x)" == "${new}x" ]]; then
      continue
    fi
    install -d -o root -g root -m 0755 "$unit_dir/$unit.service.d"
    printf '%s' "$new" >"$conf.new"
    chmod 0644 "$conf.new"
    mv -f "$conf.new" "$conf"
    changed+=("$unit")
  done
  [[ ${#changed[@]} -gt 0 ]] || return 0
  systemctl daemon-reload
  [[ "$restart" == "true" ]] || return 0
  for unit in "${changed[@]}"; do
    [[ "$unit" == *@ ]] && continue
    systemctl try-restart "$unit.service" ||
      log "WARNING: $unit を起動し直せなかった。次の起動から、足した置き場が隠れる"
  done
  return 0
}

# What the backend runs after its settings are saved (and when it starts): the
# functions above as they are, with the paths of this setup. The backend hands
# it FS_BACKENDS (the directories and databases of the storage), FS_MOUNT_POINT
# and FS_SYSTEM_CONFIG_DB in its environment.
install_storage_hide_tool() {
  local dir=/usr/local/lib/rag-system tool=/usr/local/lib/rag-system/apply-storage-hide
  install -d -o root -g root -m 0755 "$dir"
  {
    printf '#!/usr/bin/env bash\n# Written by async-setup.sh (install_storage_hide_tool); the next setup writes it again.\nset -euo pipefail\n'
    printf 'RAG_CONTAINER_DATA_DIR=%q\nRAG_STATE_DIR=%q\nRAG_AI_HOME=%q\nRAG_INDEX_HOME=%q\n' \
      "$RAG_CONTAINER_DATA_DIR" "$RAG_STATE_DIR" "$RAG_AI_HOME" "$RAG_INDEX_HOME"
    printf ': "${FS_MOUNT_POINT:=%s}"\n' "${FS_MOUNT_POINT:-/mnt/rag}"
    printf 'log() { printf "%%s\\n" "$*" >&2; }\n'
    declare -f unit_may_hide unit_may_hide_parent storage_paths_outside_data_dir ai_unit_hide_lines \
      ai_hiding_units apply_storage_hide apply_storage_hide_locked
    printf 'apply_storage_hide "$@"\n'
  } >"$tool.new"
  chown root:root "$tool.new"
  chmod 0755 "$tool.new"
  mv -f "$tool.new" "$tool"
}

# Who may connect to what, on the loopback. The services here ask for no key
# of whoever connects, and a converter or a parser in rag-ai or rag-index that
# a crafted file took over is a local user like any other. The kernel lets
# only those that talk to a service connect: IPAddressDeny= in the units
# cannot, it goes by address, and rag-index and rag-ai reach other services on
# the loopback. The uids are the ones there when the setup runs.
#
# - Ollama (SC-24, SD-91): root (the backend), the index worker, Caddy (the AI
#   gateway) and Ollama itself. Not only the API's port: a model's runner
#   listens on a port of its own that nothing fixes, so every port of a socket
#   in ollama.service's cgroup is covered.
# - whisper-server (SD-17): rag-ai (the Whisper service that starts it) and
#   root. It takes no key; a path of the start's own stands in for one, and
#   that is on its command line, which any user reads in /proc. Its port is
#   not fixed either, so the cgroup again; the Whisper service's own port is
#   left out, the backend, the index worker and Caddy call it.
# - the AI gateway's port (SD-47): rag-ai holds the AI token and would
#   otherwise reach Ollama through it, from this host. Callers from other
#   hosts come through the LXD proxy (root here).
# - Authentik's 9000 and 9443 (SD-90): root (docker-proxy) and Caddy. Anything
#   else that connects, directly or to the container's address, is the
#   gateway of the network to Authentik, the one address it takes
#   X-Forwarded-For from.
# - Caddy's ports for the LXD proxy devices (SD-89): root only. They read a
#   PROXY header from 127.0.0.1, and whoever writes one names the client.
#
# A packet's sender (its uid) is known going out, the receiving socket (its
# cgroup) coming in. So the output chain marks the first packet of a
# connection from a uid that may not connect, and the input chain turns away a
# marked one that is bound for a socket of the service. A cgroup is matched by
# its id, and a restarted service has a new one: the service's own table is
# loaded by its ExecStartPre (a service that started before the table was
# refreshed would be open), and the setup loads it again where it runs. The
# level is the depth of the cgroup, from the root of this container's cgroups
# on the kernels tried; a few more are written, as only the true one matches.
#
# Tables are made in three statements (add, delete, define) because "destroy
# table" is nftables 1.0.8 and Linux 6.3 or newer, and the container runs on
# the host's kernel: where it is not understood, nothing of the file loaded
# and Ollama stayed open to everyone, with the setup saying it was done
# (security-review-2026-10-10.md SD-92). The services need the guard to start,
# and the setup looks at the tables after loading them.
LOOPBACK_GUARD_DIR=/etc/rag-system/loopback-guard
LOOPBACK_GUARD_MARK_OLLAMA=0x10000000
LOOPBACK_GUARD_MARK_WHISPER=0x20000000

# A uid, or nothing when there is no such user (yet).
guard_uid() {  # <user>
  id -u "$1" 2>/dev/null || true
}

# "0, 993, ..." for the users of <names> that exist, after root.
guard_uid_list() {  # <user>...
  local list="0" user uid
  for user in "$@"; do
    uid="$(guard_uid "$user")"
    [[ -n "$uid" ]] && list+=", $uid"
  done
  printf '%s' "$list"
}

# The input chain's rules for the sockets of one service.
guard_cgroup_rules() {  # <mark> <cgroup path from /sys/fs/cgroup> [<port the service itself serves>]
  local mark="$1" path="$2" served="${3:-}" depth level except=""
  depth="$(awk -F/ '{ print NF }' <<<"$path")"
  [[ -n "$served" ]] && except="tcp dport != ${served} "
  for level in $(seq "$depth" "$((depth + 3))"); do
    printf '    iifname "lo" tcp flags & (syn | ack) == syn meta mark & %s != 0 %ssocket cgroupv2 level %s "%s" reject with tcp reset\n' \
      "$mark" "$except" "$level" "$path"
  done
}

# The table of one service: <table> <mark> <cgroup path> <uids that may connect> [<served port>]
guard_service_table() {
  local table="$1" mark="$2" path="$3" uids="$4" served="${5:-}"
  cat <<EOF
add table inet ${table}
delete table inet ${table}
table inet ${table} {
  chain output {
    type filter hook output priority filter; policy accept;
    tcp flags & (syn | ack) == syn meta skuid != { ${uids} } meta mark set meta mark | ${mark}
  }
  chain input {
    type filter hook input priority filter; policy accept;
$(guard_cgroup_rules "$mark" "$path" "$served")
  }
}
EOF
}

# The Docker network of Authentik's subnet, or nothing.
identity_network_subnet() {
  local subnet
  command -v docker >/dev/null 2>&1 || return 0
  subnet="$(docker network inspect ragstack_identity --format '{{(index .IPAM.Config 0).Subnet}}' 2>/dev/null || true)"
  [[ "$subnet" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$ ]] && printf '%s' "$subnet"
  return 0
}

# The bridge of Collabora's Docker network, or nothing: the name set when the
# setup made the network, else the br-<id> Docker gave one that compose made.
office_network_bridge() {
  local name id
  command -v docker >/dev/null 2>&1 || return 0
  name="$(docker network inspect ragstack_office --format '{{index .Options "com.docker.network.bridge.name"}}' 2>/dev/null || true)"
  if [[ -z "$name" ]]; then
    id="$(docker network inspect ragstack_office --format '{{.Id}}' 2>/dev/null || true)"
    [[ "$id" =~ ^[0-9a-f]{12,} ]] && name="br-${id:0:12}"
  fi
  [[ "$name" =~ ^[A-Za-z0-9_.-]{1,15}$ ]] && printf '%s' "$name"
  return 0
}

# What a new connection from Collabora's network may reach (security-review-2026-10-12.md
# SE-53): the app's port (WOPI calls back to it) and nothing else. Collabora
# parses documents, and a crafted one that takes it over (or one whose content
# makes it fetch, which net.lok_allow now stops at the engine) would otherwise
# go through Docker's NAT to the other listeners of this container, the LXD
# bridge and the LAN; the compose network is neither internal nor filtered.
# The app is reached at host.docker.internal, which is this container's own
# address (host-gateway), so that one is an input rule: only that port, only to
# an address of this container. A WOPI host that is another machine (named in
# FS_WOPI_CALLBACK_URL) is forwarded, to its addresses and that port only.
# Established replies are not touched: a connection Caddy opens to Collabora's
# published port is not one that comes in from the bridge.
# Arguments: <bridge> <app port> [<forwarded address>,<forwarded address>...]
guard_office_table() {
  local bridge="$1" port="$2" forwarded="${3:-}" list=""
  if [[ -n "$forwarded" ]]; then
    list="    iifname \"${bridge}\" ct state new ip daddr { ${forwarded//,/, } } tcp dport ${port} accept"$'\n'
  fi
  cat <<EOF
add table inet rag_office_guard
delete table inet rag_office_guard
table inet rag_office_guard {
  chain input {
    type filter hook input priority filter; policy accept;
    iifname "${bridge}" ct state new tcp dport ${port} fib daddr type local accept
    iifname "${bridge}" ct state new reject
  }
  chain forward {
    type filter hook forward priority filter; policy accept;
${list}    iifname "${bridge}" ct state new reject
  }
}
EOF
}

# The host and the port of FS_WOPI_CALLBACK_URL, "<host> <port>": the port of
# the scheme when the URL has none. Brackets and user info are not the host.
wopi_callback_target() {
  python3 - "$FS_WOPI_CALLBACK_URL" <<'PY'
from urllib.parse import urlparse
import sys
parsed = urlparse(sys.argv[1])
print(parsed.hostname or "", parsed.port or (443 if parsed.scheme == "https" else 80))
PY
}

# The one IPv4 address of a WOPI host that is another machine, or nothing (the
# host is host.docker.internal, or does not resolve; loopback does not count).
# Collabora's network reaches a name only through /etc/hosts (extra_hosts), not
# through Docker's resolver: that asks the outside from the container's side of
# the bridge, where the guard's forward rules turn it away (security-review-2026-10-12.md
# SE-53). The compose and the guard both take it from here, so the name is the
# address the guard lets through.
wopi_host_address() {
  local host="$1"
  [[ -n "$host" && "$host" != "host.docker.internal" ]] || return 0
  { getent ahostsv4 "$host" 2>/dev/null || true; } | awk '$1 !~ /^127\./ { print $1 }' | sort -u | sed -n 1p
}

# guard_office_table for this setup's Collabora network, or nothing where there
# is no such network (an AI node has no Docker). The WOPI host's port is the
# app's; its address is forwarded only when it is not host.docker.internal.
# With "require" (the callers after write_support_compose made the network) a
# network that cannot be found stops the setup: an empty table would be written
# to static.nft, and the guard loaded without it (a reload leaves the table that
# is there, and the next start has none), leaving Collabora's way out open.
# install_ollama, in the parallel phase, may come before the network is made and
# does not ask for it.
guard_office_table_for_setup() {
  local require="${1:-}" bridge target host port address=""
  [[ "${RAG_NODE_ROLE:-full}" == "ai" ]] && return 0
  bridge="$(office_network_bridge)"
  if [[ -z "$bridge" ]]; then
    [[ "$require" == "require" ]] &&
      die "Collabora の docker ネットワーク ragstack_office のブリッジが分かりません (docker が止まっているか、ネットワークがありません)。Collabora の出口の規則 (rag_office_guard) を落としたまま進めないよう止めます"
    return 0
  fi
  target="$(wopi_callback_target)" || die "FS_WOPI_CALLBACK_URL が読めません: $FS_WOPI_CALLBACK_URL"
  read -r host port <<<"$target"
  [[ "$port" =~ ^[0-9]+$ ]] || die "FS_WOPI_CALLBACK_URL のポートが分かりません: $FS_WOPI_CALLBACK_URL"
  if [[ "$host" != "host.docker.internal" ]]; then
    address="$(wopi_host_address "$host")"
    [[ -n "$address" ]] ||
      log "WARNING: FS_WOPI_CALLBACK_URL のホスト ${host} の IPv4 アドレスが引けません。Collabora のネットワークからは、このコンテナ自身のアドレスのポート ${port} にしか出られません" >&2
  fi
  guard_office_table "$bridge" "$port" "$address"
}

# The ports of Caddy that the LXD proxy devices connect to (see
# caddy_proxy_ports), as an nft set body.
guard_caddy_proxy_ports() {
  local ports=() port
  while read -r port; do
    [[ -n "$port" ]] && ports+=("$port")
  done < <(caddy_proxy_ports)
  local IFS=,
  printf '%s' "${ports[*]}"
}

# What may reach the app's ports of Caddy, which listens on every address of
# the container (the Docker bridges' gateway is where Collabora calls back to
# the app). With no authentication every request is the administrator's, so
# where that can be, only the loopback (the LXD proxy devices connect from
# there) and the Docker bridges are let in: not eth0 on the LXD bridge, where
# any local user of the host and any container on the bridge can connect
# (security-review-2026-10-10.md SD-40). The Docker bridges are docker0 and the
# br-* of the compose networks. Where no-auth cannot be (RAG_NO_AUTH_ALLOWED),
# the sign-in is what keeps others out and nothing is added.
guard_app_input_chain() {
  [[ "${RAG_NO_AUTH_ALLOWED:-false}" == "true" && "${RAG_NODE_ROLE:-full}" != "ai" ]] || return 0
  cat <<EOF
  chain input {
    type filter hook input priority filter; policy accept;
    tcp dport { ${APP_SERVICE_PORT}, ${CADDY_PROXY_PORT_APP} } iifname != { "lo", "docker0", "br-*" } reject with tcp reset
  }
EOF
}

# Who may connect to the backend's port and to Caddy's app port, where there
# can be no authentication (security-review-2026-10-12.md SE-14). There the
# administrator is whoever reaches the backend, and the backend asks no key of
# a connection on the loopback but Caddy's (X-Rag-Proxy, SE-14 in
# api/util.rs, which only Caddy and root hold). So the services whose parsers
# a crafted file may have taken over - Ollama and its runners, the MCP
# servers, the dev build and the dev frontend - are turned away at the
# connection too, before they can try the port. The backend's port is open to
# its callers: root, Caddy, and the two workers (rag-index with the full
# token, rag-ai with the AI token for its one route). Caddy's app port is
# reached by root only, the LXD proxy devices and the backend's own call to
# Office; Collabora's way back comes from a Docker bridge, which this chain
# does not see. Where there can be no no-auth mode, the sign-in is the key.
guard_app_output_rules() {
  [[ "${RAG_NO_AUTH_ALLOWED:-false}" == "true" && "${RAG_NODE_ROLE:-full}" != "ai" ]] || return 0
  printf '    tcp dport %s fib daddr type local meta skuid != { %s } reject with tcp reset\n' \
    "$FS_API_PORT" "$(guard_uid_list caddy "$RAG_INDEX_USER" "$RAG_AI_USER")"
  printf '    tcp dport %s fib daddr type local meta skuid != 0 reject with tcp reset\n' "$APP_SERVICE_PORT"
}

# With "require", Collabora's network has to be there (guard_office_table_for_setup).
write_loopback_guard() {
  local dir="$LOOPBACK_GUARD_DIR" static rules="" uids port subnet ai_uid office_table
  # What this was before it covered more than Ollama. Ollama's drop-in went
  # first: it required that unit, and stopping the unit stopped Ollama.
  if [[ -f /etc/systemd/system/rag-ollama-guard.service ]]; then
    rm -f /etc/systemd/system/ollama.service.d/guard.conf
    systemctl daemon-reload
    systemctl disable --now rag-ollama-guard >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/rag-ollama-guard.service /etc/rag-system/ollama-guard.nft
  fi
  install -d -m 0755 /etc/rag-system "$dir"
  ai_uid="$(guard_uid "$RAG_AI_USER")"

  if [[ "${INSTALL_OLLAMA:-true}" == "true" ]]; then
    port="${OLLAMA_HOST##*:}"
    [[ "$port" =~ ^[0-9]+$ ]] || die "OLLAMA_HOST のポートが分かりません: $OLLAMA_HOST"
    uids="$(guard_uid_list "$RAG_INDEX_USER" caddy ollama)"
    rules+="    tcp dport ${port} fib daddr type local meta skuid != { ${uids} } reject with tcp reset
"
    guard_service_table rag_guard_ollama "$LOOPBACK_GUARD_MARK_OLLAMA" system.slice/ollama.service "$uids" >"$dir/ollama.nft"
  else
    rm -f "$dir/ollama.nft"
  fi

  if [[ "${INSTALL_AI_WHISPER:-true}" == "true" && -n "$ai_uid" ]]; then
    guard_service_table rag_guard_whisper "$LOOPBACK_GUARD_MARK_WHISPER" system.slice/rag-whisper.service \
      "$(guard_uid_list "$RAG_AI_USER")" "$WHISPER_SERVICE_PORT" >"$dir/whisper.nft"
  else
    rm -f "$dir/whisper.nft"
  fi

  if [[ "${AI_GATEWAY_ENABLED:-false}" == "true" && -n "$ai_uid" ]]; then
    rules+="    tcp dport ${AI_GATEWAY_PORT} fib daddr type local meta skuid ${ai_uid} reject with tcp reset
"
  fi

  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    subnet="$(identity_network_subnet)"
    rules+="    ip daddr { 127.0.0.0/8${subnet:+, $subnet} } tcp dport { 9000, 9443 } meta skuid != { $(guard_uid_list caddy) } reject with tcp reset
"
  fi

  rules+="    tcp dport { $(guard_caddy_proxy_ports) } meta skuid != 0 reject with tcp reset
"
  local app_rules
  app_rules="$(guard_app_output_rules)"
  [[ -z "$app_rules" ]] || rules+="${app_rules}"$'\n'
  # In a variable, not in the file's heredoc: a failure in it stops the setup.
  office_table="$(guard_office_table_for_setup "${1:-}")" || die "Collabora のネットワークの規則を作れません"
  cat >"$dir/static.nft" <<EOF
add table inet rag_loopback_guard
delete table inet rag_loopback_guard
table inet rag_loopback_guard {
  chain output {
    type filter hook output priority filter; policy accept;
${rules}  }
$(guard_app_input_chain)
}
${office_table}
EOF
  cat >/etc/systemd/system/rag-loopback-guard.service <<EOF
[Unit]
Description=RAG System: who may connect to the services on the loopback
Before=ollama.service rag-whisper.service rag-backend.service rag-index-worker.service caddy.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f ${dir}/static.nft
ExecReload=/usr/sbin/nft -f ${dir}/static.nft
ExecStop=-/usr/sbin/nft delete table inet rag_loopback_guard
ExecStop=-/usr/sbin/nft delete table inet rag_office_guard

[Install]
WantedBy=multi-user.target
EOF
  # Caddy does not start without the guard (its ports for the proxy devices
  # take a PROXY header from 127.0.0.1), nor does Ollama; both load
  # their cgroup rules again at every start.
  mkdir -p /etc/systemd/system/caddy.service.d /etc/systemd/system/ollama.service.d
  cat >/etc/systemd/system/caddy.service.d/loopback-guard.conf <<EOF
[Unit]
Requires=rag-loopback-guard.service
After=rag-loopback-guard.service
EOF
  if [[ "${INSTALL_OLLAMA:-true}" == "true" ]]; then
    cat >/etc/systemd/system/ollama.service.d/guard.conf <<EOF
[Unit]
Requires=rag-loopback-guard.service
After=rag-loopback-guard.service

[Service]
ExecStartPre=+/usr/sbin/nft -f ${dir}/ollama.nft
EOF
  else
    rm -f /etc/systemd/system/ollama.service.d/guard.conf
  fi
}

# The guard goes in before Caddy is written and started: its ports for the LXD
# proxy devices read a PROXY header from 127.0.0.1, and are open to every local
# user until it does. The users it names are made here (write_systemd_services
# makes them again, and writes the guard again for the ones it adds).
write_loopback_guard_early() {
  ensure_ai_service_user
  write_loopback_guard require
  start_loopback_guard
}

# Whether `nft list table inet <table>` shows <needle>. Not a pipe into
# grep -q: under pipefail, grep leaves at the first match and nft, still
# writing, dies of SIGPIPE, so the table looked empty (found on dev).
guard_table_has() {  # <table> <needle>
  local listing
  listing="$(nft list table inet "$1" 2>/dev/null)" || return 1
  [[ "$listing" == *"$2"* ]]
}

# Loads what write_loopback_guard wrote, and stops the setup if a table is not
# there afterwards: a oneshot unit that failed, or one that succeeded on a
# kernel that took the file without the rule, both leave the services open.
start_loopback_guard() {
  local dir="$LOOPBACK_GUARD_DIR" entry unit file table needle
  systemctl daemon-reload
  systemctl enable rag-loopback-guard >/dev/null 2>&1 || true
  systemctl reload-or-restart rag-loopback-guard ||
    die "rag-loopback-guard が読み込めません (journalctl -u rag-loopback-guard)。このホストの核か nftables が表を作れないので、サービスを誰からでも使える状態のままにしないよう止めます"
  guard_table_has rag_loopback_guard 'reject with tcp reset' ||
    die "nft list table inet rag_loopback_guard に規則がありません。サービスを誰からでも使える状態のままにしないよう止めます"
  # Collabora's network, where there is one: its rules are in the same file.
  if grep -q 'table inet rag_office_guard' "$dir/static.nft" 2>/dev/null; then
    guard_table_has rag_office_guard 'reject' ||
      die "nft list table inet rag_office_guard に規則がありません。Collabora を、コンテナの外へ出られる状態のままにしないよう止めます"
  fi
  # The tables of the services that run now (the others load theirs when they
  # start). Their cgroup is there to be named only while they run.
  for entry in "ollama:ollama.service:rag_guard_ollama" "whisper:rag-whisper.service:rag_guard_whisper"; do
    file="$dir/${entry%%:*}.nft"
    unit="${entry#*:}"
    table="${unit#*:}"
    unit="${unit%%:*}"
    [[ -f "$file" ]] || continue
    systemctl is-active --quiet "$unit" || continue
    nft -f "$file" ||
      die "$file が読み込めません。核が socket cgroupv2 (Linux 5.13 以降) に対応していないと、$unit のポートを守れないので止めます"
    guard_table_has "$table" 'socket cgroupv2' ||
      die "nft list table inet $table に規則がありません"
  done
}

# PrivatePIDs=yes (systemd 257) is what keeps the converter broker's runs, which
# share one dynamic uid, from seeing each other in /proc. An older systemd only
# logs "Unknown key name" and starts the run without it; the run checks that it
# is alone in its PID namespace and refuses otherwise, but the setup stops
# before it comes to that (security-review-2026-10-10.md SD-62). The version is
# the one in the container, where the units run.
require_private_pids() {
  local version
  version="$(systemctl --version 2>/dev/null | awk 'NR==1 { print $2 }')"
  if ! [[ "$version" =~ ^[0-9]+$ ]] || (( version < 257 )); then
    die "systemd ${version:-?} では rag-convert@.service の PrivatePIDs=yes が効きません (257 以上が要ります)。LXD_IMAGE を ubuntu:26.04 のような新しい版にしてください"
  fi
}

write_systemd_services() {
  log "Writing systemd services"
  require_private_pids
  ensure_ai_service_user
  if [[ "${RAG_NODE_ROLE:-full}" != "ai" ]]; then
    ensure_converter_user
    ensure_mcp_user
  fi
  local ai_user_lines index_user_lines
  ai_user_lines="$(ai_service_user_lines "$RAG_AI_USER")"
  index_user_lines="$(ai_service_user_lines "$RAG_INDEX_USER")"
  local data="$RAG_CONTAINER_DATA_DIR"
  local rag_ai_after rag_ai_wants backend_exec ai_workdir ai_exec
  local rag_index_after rag_index_wants rag_index_workdir rag_index_exec
  local llama_embedding_exec convert_run_exec convert_clients
  rag_ai_after="rag-backend.service docker.service network-online.target"
  rag_ai_wants="network-online.target"
  # The index worker's converters run through the converter broker (SC-18).
  rag_index_after="rag-backend.service rag-llama-embedding.service rag-convert.socket docker.service network-online.target"
  rag_index_wants="rag-backend.service rag-llama-embedding.service rag-convert.socket network-online.target"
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
    convert_run_exec="/var/lib/rag-system/dev/backend-target/release/rag_convert_run"
  else
    backend_exec="$BACKEND_TARGET_DIR/release/fs"
    ai_workdir="$AI_WORKER_RUNTIME_DIR"
    ai_exec="$AI_WORKER_VENV/bin/python /opt/rag-system/apps/ai-worker/main.py"
    rag_index_workdir="/opt/rag-system/apps/backend-rs"
    rag_index_exec="$BACKEND_TARGET_DIR/release/rag_index_worker"
    whisper_service_exec="$BACKEND_TARGET_DIR/release/whisper_service"
    convert_run_exec="$BACKEND_TARGET_DIR/release/rag_convert_run"
    mkdir -p "$AI_WORKER_RUNTIME_DIR"
  fi
  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    llama_embedding_exec="/var/lib/rag-system/dev/backend-target/release/llama-native-launcher"
  else
    llama_embedding_exec="$BACKEND_TARGET_DIR/release/llama-native-launcher"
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
${ai_user_lines}
WorkingDirectory=/opt/rag-system/apps/backend-rs
EnvironmentFile=/etc/rag-system/embedding.env
ExecStart=${llama_embedding_exec} --host ${LLAMA_CPP_EMBEDDING_SERVER_HOST} --port ${LLAMA_CPP_EMBEDDING_SERVER_PORT} --embedding --pooling cls --no-ui --parallel 1 -m ${AI_EMBEDDING_NATIVE_MODEL} -c ${AI_EMBEDDING_NATIVE_CONTEXT} -b ${AI_EMBEDDING_NATIVE_BATCH} -ub ${AI_EMBEDDING_NATIVE_UBATCH} -t ${AI_EMBEDDING_NATIVE_THREADS} --threads-batch ${AI_EMBEDDING_NATIVE_THREADS} -ngl ${AI_EMBEDDING_NATIVE_GPU_LAYERS}
ExecStartPost=/bin/sh -lc 'i=0; while [ \$i -lt 300 ]; do if curl -fsS http://127.0.0.1:${LLAMA_CPP_EMBEDDING_SERVER_PORT}/v1/models >/dev/null; then exit 0; fi; i=\$((i + 1)); sleep 1; done; echo "llama embedding server did not become ready" >&2; exit 1'
Restart=always
RestartSec=5
# Hardening: no key in its environment but its own (LLAMA_API_KEY), nothing
# of the data directory, and it writes only the launcher's record
# (security-review-2026-10-06.md SR-16 / SR-37 / SR-74). A PID namespace of
# its own, so the parsers that share its user cannot signal it (SE-38; the port
# is still open to whoever binds it while the unit is down, security-leftovers-2026-10-13.md).
$(ai_unit_sandbox_lines "$RAG_AI_HOME" "" "-/run/rag-system/native-backends/llama")

[Install]
WantedBy=multi-user.target
EOF

  # Root, with UMask=0077: what it writes is root's alone, inside the data
  # directory (prepare_data_dirs) and outside it (the photo preview caches in
  # /tmp, scratch files). The two things others read are opened explicitly:
  # run_code's code and inputs are made 0644 for the sandbox's uid 65534 on
  # the run's own mount, and the FUSE mount point (and any directory made on
  # the way to it, here and in the backend) is 0755 for Samba and the host's
  # users. No mount namespace for the backend itself: the FUSE mount it makes
  # has to be seen by everyone (security-review-2026-10-06.md SR-16). The
  # converters it starts on uploaded files are handed the files as
  # descriptors, with a workspace of their own each (ensure_converter_user,
  # SR-44), as a uid of that workspace's own above 3000000 (no account: root
  # may become it; security-review-2026-10-07.md SC-12), and each in a mount
  # namespace of its own: the FUSE mount's parent, the data directory and the
  # storage are covered, and the workspace is its /tmp, /var/tmp and /dev/shm
  # (common/converter_sandbox.rs, security-review-2026-10-10.md SD-15, SD-21).
  # Only a converter that uses the GPU (ffmpeg's hardware conversion and its
  # probe, the upscaler) keeps rag-convert's groups (video, render) and the
  # container's /dev, where the GPU's nodes are open to every uid; the others
  # have a /dev of their own and no group but their own
  # (security-review-2026-10-12.md SE-40).
  cat >/etc/systemd/system/rag-backend.service <<EOF
[Unit]
Description=RAG System Backend
After=rag-llama-embedding.service docker.service network-online.target sssd.service
Wants=rag-llama-embedding.service network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/rag-system/apps/backend-rs
EnvironmentFile=/etc/rag-system/backend.env
UMask=0077
ExecStartPre=/bin/sh -lc 'umask 022; mkdir -p "$FS_MOUNT_POINT"; fusermount3 -uz "$FS_MOUNT_POINT" 2>/dev/null || umount -l "$FS_MOUNT_POINT" 2>/dev/null || true'
ExecStart=${backend_exec}
ExecStopPost=/bin/sh -lc 'fusermount3 -uz "$FS_MOUNT_POINT" 2>/dev/null || umount -l "$FS_MOUNT_POINT" 2>/dev/null || true'
Restart=always
RestartSec=5
# The backend splits its cgroup: itself in main, the converters in a cgroup
# with their own task and memory caps (FS_CONVERTER_TASKS_MAX /
# FS_CONVERTER_MEMORY_MAX, security-review-2026-10-07.md SC-17).
Delegate=yes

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
${index_user_lines}
WorkingDirectory=${rag_index_workdir}
EnvironmentFile=/etc/rag-system/index-worker.env
ExecStart=${rag_index_exec}
Restart=always
RestartSec=5
# Hardening: a user of its own (rag-index), since it holds the full token and
# the AI services must not reach it in /proc/<pid>/environ (SR-37). It talks
# HTTP to the backend and the AI services, and writes its scratch directory
# and the whisper.cpp log (logs/native-index, bound over logs/native, so it
# shares no writable directory with rag-ai). /run/rag-system stays read-only:
# it only reads the launcher's record there (SR-16).
$(ai_unit_sandbox_lines "$RAG_INDEX_HOME" "${data}/tmp/index ${data}/logs/native-index:${data}/logs/native" "")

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
${ai_user_lines}
WorkingDirectory=${ai_workdir}
EnvironmentFile=/etc/rag-system/ai-worker.env
Environment=AI_WORKER_MODE=${ai_service}
Environment=AI_WORKER_SERVICE_PORT=${ai_port}
ExecStart=${ai_exec}
Restart=always
RestartSec=5
# Hardening: model caches live under the service user's HOME (/var/lib/rag-ai:
# ~/.cache, ~/.insightface), so HOME stays writable; the rest of the system
# does not, and the data directory is empty to them (SR-16).
$(ai_unit_sandbox_lines "$RAG_AI_HOME" "" "")

[Install]
WantedBy=multi-user.target
EOF
  done

  cat >/etc/systemd/system/rag-whisper.service <<EOF
[Unit]
Description=RAG System AI service (whisper)
After=rag-backend.service rag-convert.socket network-online.target rag-loopback-guard.service
Wants=rag-convert.socket network-online.target
Requires=rag-loopback-guard.service

[Service]
Type=simple
${ai_user_lines}
WorkingDirectory=${rag_index_workdir}
EnvironmentFile=/etc/rag-system/whisper.env
Environment=WHISPER_SERVICE_PORT=${WHISPER_SERVICE_PORT}
# The table that keeps whisper-server's port (SD-17) to this service's own
# user: loaded at every start, as the cgroup it names is new each time.
ExecStartPre=+/usr/sbin/nft -f ${LOOPBACK_GUARD_DIR}/whisper.nft
ExecStart=${whisper_service_exec}
Restart=always
RestartSec=5
# Hardening: the AI token is its only key (SR-37). It writes the media it is
# sent (tmp/whisper), the whisper.cpp log (logs/native) and whisper's state
# (SR-16).
$(ai_unit_sandbox_lines "$RAG_AI_HOME" "${data}/tmp/whisper ${data}/logs/native" "-/run/rag-system/native-backends/whisper")

[Install]
WantedBy=multi-user.target
EOF

  # The converter broker (security-review-2026-10-07.md SC-18): the index
  # worker (rag-index) and the Whisper service (rag-ai) are not root, so their
  # ffmpeg, ffprobe, pdftotext and soffice get a uid from systemd instead. One
  # rag-convert@ unit per connection, with no network, a /tmp of its own, the
  # data directory out of sight and nothing else it can write; systemd removes
  # it all, with what the converter left running, when the run ends. Runs at
  # the same time share the dynamic user (systemd shares one per name; a name
  # per run would pass the 31 characters a user name may have), so each has a
  # PID namespace of its own and cannot see, signal or trace another. The
  # name is not rag-convert: systemd takes a static user of the name over a
  # dynamic one, and that one is the backend's converters'. The socket belongs
  # to the group of the two that call it (rag-convert-clients, mode 0660), and
  # the run checks the peer again, before it reads a byte (--clients): a
  # socket open to every local user let any of them hold the 32 connections
  # and stop every document's conversion (security-review-2026-10-10.md SD-16).
  # No more than 24 of the 32 for one user, so that neither of the two can take
  # the other's.
  convert_clients="$RAG_AI_USER"
  [[ "${RAG_NODE_ROLE:-full}" == "ai" ]] || convert_clients="$RAG_INDEX_USER,$RAG_AI_USER"
  cat >/etc/systemd/system/rag-convert.socket <<EOF
[Unit]
Description=RAG System converter broker (index worker, whisper)

[Socket]
ListenStream=/run/rag-convert.sock
Accept=yes
SocketUser=root
SocketGroup=${RAG_CONVERT_CLIENTS_GROUP}
SocketMode=0660
MaxConnections=32
MaxConnectionsPerSource=24

[Install]
WantedBy=sockets.target
EOF

  cat >/etc/systemd/system/rag-convert@.service <<EOF
[Unit]
Description=RAG System converter run
CollectMode=inactive-or-failed

[Service]
Type=simple
ExecStart=${convert_run_exec} --clients ${convert_clients}
StandardInput=socket
StandardOutput=journal
StandardError=journal
DynamicUser=yes
User=rag-convert-run
PrivatePIDs=yes
PrivateNetwork=yes
PrivateTmp=yes
PrivateDevices=yes
PrivateIPC=yes
ProtectSystem=strict
ProtectHome=yes
ProtectProc=invisible
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
NoNewPrivileges=yes
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
RestrictAddressFamilies=AF_UNIX
LockPersonality=yes
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM
CapabilityBoundingSet=
UMask=0077
LimitCORE=0
# Per run (the backend's converters share these as one cgroup).
TasksMax=${FS_CONVERTER_TASKS_MAX:-2048}
MemoryMax=${FS_CONVERTER_MEMORY_MAX:-8G}
RuntimeMaxSec=4h
TemporaryFileSystem=${data}:ro
# What lies outside the data directory: storage-hide.conf (SD-54).
EOF

  if [[ "${DEV_MODE:-false}" == "true" ]]; then
    ensure_frontend_dev_user
    ensure_dev_build_user
    # Nothing in the tree is written by root here. The tree is the host's
    # repository, which the container's uid 1000 can write: a root that wrote
    # in it (install -d on node_modules/.vite-temp, which follows a symlink
    # that uid put there, or pnpm install reading its .npmrc) was a way to
    # root (security-review-2026-10-10.md SD-93).
    #  - The first ExecStartPre is root's and touches only the state outside
    #    the tree: the pnpm store and home and Vite's cache are the Vite user's.
    #  - The install is the Vite user's (no `+`): node_modules is its, which
    #    the setup hands over once (prepare_dev_frontend_tree in
    #    configure_dev_runtime), and the install runs no script and no pnpmfile
    #    of the tree's (SC-79).
    #  - Vite loads its config in memory (--configLoader runner) rather than
    #    writing a bundled copy to node_modules/.vite-temp, and the preview
    #    runtime's cache goes to XDG_CACHE_HOME/tsx-preview-runtime (the config
    #    follows it), so the tree is only read.
    # ReadWritePaths= entries carry a `-` (a path that is missing is left out),
    # since systemd sets the namespace up even for the root step, and the cache
    # is made by that step: without it a first start stops at NAMESPACE.
    # A cache Vite wrote while it ran as root starts anew (emptied, rather
    # than chown -R as root over a tree another user can write; the directory
    # itself stays, as the unit binds it). The marker of the installed lock
    # files sits in that cache: a `%s` in a unit is the user's shell, so the
    # marker used to hold "/bin/bash" and the install ran at every start.
    cat >/etc/systemd/system/rag-frontend-dev.service <<EOF
[Unit]
Description=RAG System Frontend Vite Dev Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RAG_FRONTEND_DEV_USER}
Group=${RAG_FRONTEND_DEV_USER}
WorkingDirectory=/opt/rag-system/apps/frontend-web
Environment=CHOKIDAR_USEPOLLING=true
Environment=INTERNAL_COLLABORA_URL=${APP_PUBLIC_URL%/}
Environment=PNPM_HOME=/var/lib/rag-system/dev/pnpm-home
Environment=XDG_CACHE_HOME=/var/lib/rag-system/dev/frontend-cache
ExecStartPre=+/bin/sh -lc 'mkdir -p /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home && if [ -n "\$(find /var/lib/rag-system/dev/frontend-cache -maxdepth 2 -user root 2>/dev/null | head -1)" ]; then find /var/lib/rag-system/dev/frontend-cache -mindepth 1 -delete; fi && install -d -o ${RAG_FRONTEND_DEV_USER} -g ${RAG_FRONTEND_DEV_USER} -m 0700 /var/lib/rag-system/dev/frontend-cache && if [ -n "\$(find /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home -maxdepth 2 ! -user ${RAG_FRONTEND_DEV_USER} 2>/dev/null | head -1)" ]; then chown -R -h ${RAG_FRONTEND_DEV_USER}:${RAG_FRONTEND_DEV_USER} /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home; fi'
ExecStartPre=/bin/sh -lc 'cd /opt/rag-system/apps/frontend-web && lock_hash="\$(sha256sum package.json pnpm-lock.yaml .npmrc 2>/dev/null | sha256sum | cut -d" " -f1)" && marker=/var/lib/rag-system/dev/frontend-cache/pnpm-lock.sha256 && if [ ! -x node_modules/.bin/vite ] || [ "\$(cat "\$marker" 2>/dev/null)" != "\$lock_hash" ]; then CI=true pnpm install --frozen-lockfile --prefer-offline --ignore-scripts --ignore-pnpmfile --store-dir /var/lib/rag-system/dev/pnpm-store && printf "%%s\n" "\$lock_hash" >"\$marker"; fi'
ExecStart=/bin/sh -lc 'exec pnpm dev --configLoader runner --host 127.0.0.1 --port ${DEV_FRONTEND_PORT}'
Restart=always
RestartSec=5
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=-/var/lib/rag-system/dev/frontend-cache -/var/lib/rag-system/dev/pnpm-store -/var/lib/rag-system/dev/pnpm-home -/opt/rag-system/apps/frontend-web/node_modules

[Install]
WantedBy=multi-user.target
EOF
  else
    systemctl disable --now rag-frontend-dev >/dev/null 2>&1 || true
  fi

  # What lies outside the data directory, hidden from these units by a drop-in
  # of each (SD-54). The backend runs the same code again, through the tool,
  # when storage is added in the settings; the units are started below.
  [[ "${RAG_NODE_ROLE:-full}" == "ai" ]] || install_storage_hide_tool
  apply_storage_hide

  write_loopback_guard require
  start_loopback_guard
  if [[ "${DEV_MODE:-false}" != "true" ]]; then
    systemctl enable rag-convert.socket
    systemctl restart rag-convert.socket
  fi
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
main "$@"
INSTALL
  chmod +x "$out"
}

# The Caddy ports' proxy devices send a PROXY protocol header (PA-164), but
# only once the Caddyfile in the container understands it: a Caddy without
# the listener wrapper would read the header as a broken request. Before the
# container install has written the new Caddyfile (first setup, or an upgrade
# from an older one) the devices go without it, and main() configures them
# again after the install. SMB (445) never gets it: smbd does not speak it.
#
# The header goes to ports of their own, not to the public ones: a public port
# is open to every local process, and one that put a header in front of its
# request named the client address (security-review-2026-10-10.md SD-89).
# Caddy reads the header there from 127.0.0.1, which the devices connect from
# (as root: the guard in the container lets no one else connect to them). The
# numbers are the container script's CADDY_PROXY_PORT_*, and a test keeps the
# two together. An LXD proxy device cannot send the header to a UNIX socket
# (the device is refused), so these are TCP ports.
CADDY_PROXY_PORT_APP=18401
CADDY_PROXY_PORT_AUTH=18402
CADDY_PROXY_PORT_AI=18403

caddy_proxy_protocol_ready() {
  lxc exec "$LXD_CONTAINER_NAME" -- grep -Eqs '^    servers :[0-9]+ \{' /etc/caddy/Caddyfile
}

configure_lxd_proxies() {
  log "Configuring LXD proxy devices"
  local proxy_protocol=false app_connect="$APP_SERVICE_PORT" auth_connect="$AUTHENTIK_SERVICE_PORT" ai_connect="$AI_GATEWAY_PORT"
  if caddy_proxy_protocol_ready; then
    proxy_protocol=true
    app_connect="$CADDY_PROXY_PORT_APP"
    auth_connect="$CADDY_PROXY_PORT_AUTH"
    ai_connect="$CADDY_PROXY_PORT_AI"
  fi
  lxc config device remove "$LXD_CONTAINER_NAME" rag_http >/dev/null 2>&1 || true
  lxc config device remove "$LXD_CONTAINER_NAME" rag_https >/dev/null 2>&1 || true
  lxc config device remove "$LXD_CONTAINER_NAME" rag_app_custom >/dev/null 2>&1 || true
  lxc config device remove "$LXD_CONTAINER_NAME" rag_auth_custom >/dev/null 2>&1 || true
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    # AI ノードが外へ開けるのは AI ゲートウェイの 1 ポートだけ
    lxc config device remove "$LXD_CONTAINER_NAME" rag_app >/dev/null 2>&1 || true
    lxc config device remove "$LXD_CONTAINER_NAME" rag_auth >/dev/null 2>&1 || true
  else
    upsert_proxy "$LXD_CONTAINER_NAME" rag_app "$PUBLIC_BIND_ADDRESS" "$APP_SERVICE_PORT" "$app_connect" "$proxy_protocol"
    upsert_proxy "$LXD_CONTAINER_NAME" rag_auth "$PUBLIC_BIND_ADDRESS" "$AUTHENTIK_SERVICE_PORT" "$auth_connect" "$proxy_protocol"
  fi
  if [[ "${AI_GATEWAY_ENABLED:-false}" == "true" ]]; then
    upsert_proxy "$LXD_CONTAINER_NAME" rag_ai "$PUBLIC_BIND_ADDRESS" "$AI_GATEWAY_PORT" "$ai_connect" "$proxy_protocol"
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

# What the tree holds is read and run by the build user, not by root: the tree
# is the host's repository, which the container's uid 1000 can write
# (security-review-2026-10-10.md SD-93). The user is made in the bootstrap phase
# (ensure_dev_build_user in the container installer); this heredoc has no
# functions of that script, so the one command it needs is written out.
build_user=rag-dev-build
build_home=/var/lib/rag-system/dev/build-home
frontend_user=rag-frontend-dev
id -u "$build_user" >/dev/null 2>&1 || { echo "$build_user がありません (container の installer の bootstrap が作る)" >&2; exit 1; }
id -u "$frontend_user" >/dev/null 2>&1 || { echo "$frontend_user がありません (container の installer の bootstrap が作る)" >&2; exit 1; }
as_build_user() {
  setpriv --reuid="$build_user" --regid="$build_user" --init-groups --no-new-privs -- \
    env -i HOME="$build_home" TMPDIR="$build_home/tmp" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 "$@"
}

mkdir -p /var/lib/rag-system/dev/ai-worker-runtime /var/lib/rag-system/dev/backend-target
req_hash="$(sha256sum \
  /opt/rag-system/apps/ai-worker/requirements.txt \
  /opt/rag-system/apps/ai-worker/requirements-bootstrap.txt \
  /opt/rag-system/apps/ai-worker/install_worker_requirements.py \
  /opt/rag-system/apps/ai-worker/locks/*.txt \
  | sha256sum | awk '{print $1}')"
venv=/var/lib/rag-system/dev/ai-worker-venv
marker=/var/lib/rag-system/dev/ai-worker-requirements.sha256
if [[ ! -x "$venv/bin/python" || "$req_hash" != "$(cat "$marker" 2>/dev/null || true)" ]]; then
  # Recreate from scratch: an in-place reinstall keeps stale wheels that
  # already satisfy unpinned requirements (e.g. PyPI torchvision vs +cu126).
  rm -rf "$venv"
  install -d -o "$build_user" -g "$build_user" -m 0755 "$venv"
  as_build_user python3 -m venv "$venv"
  # The venv's own tools from a hashed list, wheels only (SC-72).
  as_build_user "$venv/bin/python" -m pip install --require-hashes --only-binary :all: \
    -r /opt/rag-system/apps/ai-worker/requirements-bootstrap.txt
  as_build_user "$venv/bin/python" /opt/rag-system/apps/ai-worker/install_worker_requirements.py \
    --python "$venv/bin/python" \
    --requirements /opt/rag-system/apps/ai-worker/requirements.txt
  printf '%s\n' "$req_hash" >"$marker"
elif [[ "$(stat -c %U "$venv")" != "$build_user" ]]; then
  # A venv an earlier setup made as root, whose wheels were checked against
  # the hashes: it becomes the build user's rather than being fetched again
  # (6 GB), so the next change of the requirements can rebuild it as that user.
  chown -R -h "$build_user:$build_user" "$venv"
fi

pnpm_version="$(as_build_user python3 /opt/rag-system/scripts/setup/frontend_pnpm_version.py)"
if ! command -v pnpm >/dev/null 2>&1 || [[ "$(pnpm --version)" != "$pnpm_version" ]]; then
  # The tarball, checked against package.json's sha512 (install_pinned_pnpm, SC-72).
  pnpm_sha512="$(as_build_user python3 /opt/rag-system/scripts/setup/frontend_pnpm_version.py --sha512)"
  pnpm_dir="$(mktemp -d)"
  (cd "$pnpm_dir" && npm pack --silent "pnpm@${pnpm_version}" >/dev/null)
  if [[ "$(sha512sum "$pnpm_dir/pnpm-${pnpm_version}.tgz" 2>/dev/null | awk '{print $1}')" != "$pnpm_sha512" ]]; then
    echo "pnpm ${pnpm_version} の tarball の sha512 が package.json の packageManager と合いません" >&2
    exit 1
  fi
  npm install -g "$pnpm_dir/pnpm-${pnpm_version}.tgz"
  rm -rf "$pnpm_dir"
fi
# The Vite unit (rag-frontend-dev) installs and serves as its own user and
# never writes the tree as root, so node_modules is handed over to that user
# here, once for each setup. The one place root writes in the tree is the
# directory itself: a symlink or file another user left there goes
# (rm -f does not follow it), the directory is made if it is missing, and
# chown -R -h changes owners without following a link. The pnpm store and home
# are the Vite user's too (the install hard-links node_modules from the store).
node_modules=/opt/rag-system/apps/frontend-web/node_modules
if [[ -L "$node_modules" || -f "$node_modules" ]]; then
  rm -f "$node_modules"
fi
[[ -d "$node_modules" ]] || mkdir "$node_modules"
mkdir -p /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home
chown -R -h "$frontend_user:$frontend_user" "$node_modules" /var/lib/rag-system/dev/pnpm-store /var/lib/rag-system/dev/pnpm-home
# The marker of the lock files the install saw moved into Vite's cache.
rm -f /var/lib/rag-system/dev/frontend-pnpm-lock.sha256

  docker rm -f rag-frontend-dev >/dev/null 2>&1 || true
  systemctl daemon-reload
  # shellcheck disable=SC2086 # ユニット名リストは意図的に単語分割する
  systemctl enable rag-convert.socket rag-backend rag-index-worker rag-frontend-dev ${RAG_AI_UNITS_ENABLED:-} >/dev/null
  systemctl restart rag-convert.socket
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
  # cargo runs as the build user, not as root: the build scripts and
  # proc-macros of the crates, and the tree's own cargo configuration, are
  # run by it (security-review-2026-10-10.md SD-93). The toolchain is root's
  # (rustup in /root, which only root can enter), so what the build needs of it
  # is copied to a directory the user can read: hard links where the disk is
  # the same one, so the copy costs nothing and a later `rustup update` (which
  # puts new files beside the old) leaves it as it was. The cargo home (the
  # crates it fetches) and the target directory are the user's. --locked: a
  # Cargo.lock that is out of date is an error, not a file cargo rewrites in
  # the tree.
  lxc exec "$LXD_CONTAINER_NAME" -- bash -s <<'CONTAINER'
set -Eeuo pipefail
build_user=rag-dev-build
build_home=/var/lib/rag-system/dev/build-home
target=/var/lib/rag-system/dev/backend-target
toolchain=/var/lib/rag-system/dev/rust-toolchain
id -u "$build_user" >/dev/null 2>&1 || { echo "$build_user がありません (container の installer の bootstrap が作る)" >&2; exit 1; }
# shellcheck disable=SC1091
source "$HOME/.cargo/env" 2>/dev/null || true
sysroot="$(rustc --print sysroot)"
stamp="$(rustc -vV | sha256sum | awk '{print $1}')"
if [[ "$(cat "$toolchain/.stamp" 2>/dev/null || true)" != "$stamp" ]]; then
  rm -rf "$toolchain"
  cp -al "$sysroot" "$toolchain" 2>/dev/null || { rm -rf "$toolchain"; cp -a "$sysroot" "$toolchain"; }
  printf '%s\n' "$stamp" >"$toolchain/.stamp"
fi
mkdir -p "$target"
# What a root build left in the target (a cargo run by hand) is the user's again.
if [[ -n "$(find "$target" ! -user "$build_user" -print -quit)" ]]; then
  chown -R -h "$build_user:$build_user" "$target"
fi
cd /opt/rag-system/apps/backend-rs
setpriv --reuid="$build_user" --regid="$build_user" --init-groups --no-new-privs -- \
  env -i HOME="$build_home" TMPDIR="$build_home/tmp" LANG=C.UTF-8 \
    PATH="$toolchain/bin:/usr/local/bin:/usr/bin:/bin" \
    CARGO_HOME="$build_home/cargo" CARGO_TARGET_DIR="$target" \
    cargo build --release --bins --locked
CONTAINER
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
systemctl enable rag-convert.socket rag-backend rag-index-worker rag-frontend-dev ${RAG_AI_UNITS_ENABLED:-} >/dev/null 2>&1 || true
if [[ -n "${RAG_AI_UNITS_DISABLED:-}" ]]; then
  systemctl disable --now ${RAG_AI_UNITS_DISABLED} >/dev/null 2>&1 || true
fi
systemctl restart rag-convert.socket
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
  curl -fsS -H "X-Internal-Token: \$FS_AI_INTERNAL_API_TOKEN" $gateway_url/ollama/api/version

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
    print_plain_http_warning
    return
  fi

  cat <<EOF

Deployment files were pushed into LXD; no host directory was mounted.

Generated secrets are in $(host_secrets_file) (host), with a copy at
$(container_secrets_file) in the container. Keep the host file (back it up
if you remove this directory): Authentik's database was created with these
secrets. If it is lost, the next setup reads them back from the container copy
as long as the container and its data still exist.

App URL:       $APP_PUBLIC_URL
Authentik URL: $AUTHENTIK_PUBLIC_URL
App upstream:  $PUBLIC_BIND_ADDRESS:$APP_SERVICE_PORT
Auth upstream: $PUBLIC_BIND_ADDRESS:$AUTHENTIK_SERVICE_PORT
$data_summary

Initial Authentik admin:
  username: akadmin
  password: see AUTHENTIK_BOOTSTRAP_PASSWORD in $(host_secrets_file)

Useful commands:
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-backend
  lxc exec $LXD_CONTAINER_NAME -- systemctl status rag-yomitoku
  lxc exec $LXD_CONTAINER_NAME -- docker compose -p ragstack -f /opt/rag-system/deploy/support-services/docker-compose.yml ps

EOF
  print_plain_http_warning
}

# With a plain-HTTP APP_PUBLIC_URL (the default), the session cookie has no
# Secure attribute (FS_COOKIE_SECURE follows the scheme), so it crosses the
# network in the clear, and since cookies are not kept apart by port, the
# browser also sends it to whatever listens on another port of the same host
# (security-review-2026-10-06.md SR-10). HTTPS cannot be forced from here, so
# the summary says so and how to switch.
print_plain_http_warning() {
  [[ "${APP_PUBLIC_URL,,}" == http://* ]] || return 0
  local host="${APP_PUBLIC_URL#*://}"
  host="${host%%/*}"
  if [[ "$host" == \[* ]]; then host="${host%%]*}]"; else host="${host%:*}"; fi
  cat <<EOF
WARNING: APP_PUBLIC_URL ($APP_PUBLIC_URL) が平文の http です。
  - ログインのセッションの Cookie が暗号化されずに流れ、経路の途中で読めます。
  - Cookie はポートで分けられないので、ブラウザーは同じホスト ($host) の
    別のポートにも Cookie を送ります。そのホストにログインできる人が空いたポートで
    待ち受ければ、利用者のセッションを受け取ってそのまま使えます。
  https にするには:
  1. TLS を終端するプロキシをこのホストの前に置く (例: tailscale serve、証明書を
     持った Caddy や nginx)。中継先はアプリが $PUBLIC_BIND_ADDRESS:$APP_SERVICE_PORT、
     Authentik が $PUBLIC_BIND_ADDRESS:$AUTHENTIK_SERVICE_PORT。
  2. $CONFIG_FILE の APP_PUBLIC_URL と AUTHENTIK_PUBLIC_URL を、そのプロキシの
     https:// の URL にする。
  3. ./async-setup.sh を流し直す。https の URL なら、Cookie に Secure が付き、
     HSTS のヘッダも送ります。
  詳しくは docs/setup.md の「HTTPS で公開する」。

EOF
}

main() {
  local setup_started_ns
  setup_started_ns="$(now_ns)"

  run_timed_step "Validating setup inputs" ensure_config
  run_timed_step "Checking for a second config file" check_single_config_format
  run_timed_step "Checking required tools" require_tools
  run_timed_step "Loading configuration" source_config
  run_timed_step "Ensuring native-stack assets" ensure_native_stack_assets
  run_timed_step "Ensuring web assets" ensure_web_assets
  run_timed_step "Launching or reusing LXD container" launch_container
  run_timed_step "Configuring LXD data mount" configure_lxd_data_mount
  run_timed_step "Resolving setup secrets" resolve_setup_secrets
  if [[ "$DEV_MODE" == "true" ]]; then
    run_timed_step "Removing dev source mount" remove_dev_source_mount_if_present
  fi
  run_timed_step "Configuring LXD proxy devices" configure_lxd_proxies
  run_timed_step "Packing and pushing installer support files" push_payload_support_files
  run_timed_step "Running archive build and container install in parallel" run_payload_parallel_phase
  run_timed_step "Running container worker phase" run_install_workers
  # The container now has a Caddyfile that reads PROXY headers (PA-164).
  run_timed_step "Configuring LXD proxy devices (client addresses)" configure_lxd_proxies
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
#   コンテナと、各サービスの env ファイル (backend.env・ai-worker.env・
#   index-worker.env・whisper.env・embedding.env) のすべてへ伝搬できる。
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
      printf '設定一覧 (書き込み先: h=ホストのみ c=コンテナ b=backend.env a=ai-worker.env i=index-worker.env w=whisper.env l=embedding.env x=自動導出)\n'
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
