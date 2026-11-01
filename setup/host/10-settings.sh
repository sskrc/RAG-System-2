# shellcheck shell=bash
# The settings' table (every setting's name, where it goes, its default and its
# description), what follows from it, and `./async-setup.sh settings`.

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
#     !required = 既定値が無く、運用者が書く。無ければ source_config が止める
#
# 設定一覧を見るには: ./async-setup.sh settings
# TOML リファレンスを出すには: ./async-setup.sh settings --toml
# =============================================================================
settings_table() {
  cat <<'TABLE'
DEV_MODE|c|!code|--dev フラグで設定される (直接編集しない)
CONTAINER_TIMEZONE|c||コンテナのタイムゾーン (未設定=UTC、devブートストラップはAsia/Tokyo)
LXD_CONTAINER_NAME|h|!code|LXDコンテナ名 (既定: prod=rag-system / dev=rag-system-dev)
FS_INSTANCE_NAME|cb|!code|UIに表示するインスタンス名 (既定: prod=RAG System / dev=RAG System Dev)
LXD_IMAGE|h|ubuntu:26.04|LXDコンテナのベースイメージ (ubuntu:X.Y。systemd 257 以上。docs/setup.md の「対応する環境」)
RECREATE_CONTAINER|h|false|true で既存コンテナを破棄して再作成
PUBLIC_BIND_ADDRESS|h|!required|LXD proxy がホスト側で LISTEN するアドレス (既定値は無い)
APP_SERVICE_PORT|c|28080|アプリのホスト公開ポート (Caddy への proxy)
AUTHENTIK_SERVICE_PORT|c|29000|Authentik のホスト公開ポート
APP_PUBLIC_URL|cb|http://$PUBLIC_BIND_ADDRESS:$APP_SERVICE_PORT|アプリの公開URL (ブラウザがアクセスするURL。バックエンドはログアウト後の戻り先にも使う。既定は待ち受けのアドレスとポート)
AUTHENTIK_PUBLIC_URL|c|http://$PUBLIC_BIND_ADDRESS:$AUTHENTIK_SERVICE_PORT|Authentik (認証基盤) の公開URL (既定は待ち受けのアドレスとポート)
ENABLE_GPU|h|auto|GPUパススルー (auto/none/1/GPU UUID/JSON指定)
DEV_SOURCE_DIR|h|$SCRIPT_DIR|devモードでコンテナにマウントするリポジトリのパス
DEV_FRONTEND_PORT|c|5173|devモードの Vite dev サーバポート
RAG_DATA_DIR|h||ホスト側データディレクトリ (空=LXDストレージに保存)
ALLOW_DATA_MOUNT_CHANGE|h|false|true のときだけ、コンテナの既存のデータのマウント (rag-data) を外す・別のディレクトリに差し替える。RAG_DATA_DIR が空になった・変わったのに false なら止まる (設定の取り違えで、空のデータディレクトリのまま全サービスが作り直されるのを防ぐ)
RAG_CONTAINER_DATA_DIR|c|/srv/rag-data|コンテナ内のデータディレクトリ
RAG_NODE_ROLE|c|full|ノードの役割 (full=全部 / ai=AI-Router のノード: AI-Router と、選んだ AI サービス (INSTALL_OLLAMA / INSTALL_AI_*)・埋め込みサーバー・変換の仲介だけを置き、AI-Router の 1 ポートを外に開く。バックエンド/フロント/認証基盤/Docker は入れない)
INSTALL_AI_ROUTER|c|true|AI-Router (ai_router: GPU の割り振り・互換 API・ターン API・管理画面。docs/ai-router.md) を入れるか。RAG_NODE_ROLE=ai では常に true。full では RAG-System と同じ機械に入れる (127.0.0.1 だけで待ち受け、AI_ROUTER_PUBLIC=true のときだけ外に開く)
AI_ROUTER_PUBLIC|c|false|AI-Router を、Caddy が AI_ROUTER_PORT の 1 ポートで外に開くか (RAG_NODE_ROLE=ai では常に true)。開くのは AI-Router だけで、中身はトークンが決める。TLS はこのホストの前に置くプロキシで終端する (docs/setup.md の「AI-Router を開く」)
AI_ROUTER_PORT|c|28090|AI-Router のホスト公開ポート (AI_ROUTER_PUBLIC=true のとき。ほかのアプリはここを AI-Router の URL にする)
AI_ROUTER_PUBLIC_URL|c|http://$PUBLIC_BIND_ADDRESS:$AI_ROUTER_PORT|AI-Router の公開 URL (呼び手が使う URL。https:// なら Caddy が HSTS を付ける。capabilities の public_url になる)
AI_ROUTER_ADMIN_PUBLIC|c|false|AI-Router を外に開くとき、管理画面 (/ui/) と管理の API (/admin/) も外に出すか。既定の false では外からは 404 (管理は、コンテナの中の 127.0.0.1 から)。外から管理するなら true に書く。どちらも管理のトークンが要る
AI_ROUTER_LISTEN_PORT|c|8700|AI-Router がコンテナの 127.0.0.1 で待ち受けるポート (Caddy と、同じ機械の RAG-System が使う。ループバックの番が root・Caddy・rag-index だけに絞る)
AI_ROUTER_DATA_DIR|c|/var/lib/ai-router|AI-Router のデータの場所 (router.db とファイルの仮置き。絶対パス。変換用の子からは見えなくする)
AI_ROUTER_SEARXNG_URL|c||AI-Router のチャットの Web 検索 (web_search) が使う SearXNG の URL。空なら、RAG-System と同じ機械では SEARXNG_URL、AI-Router だけのノードでは Web 検索なし
AI_ROUTER_YT_DLP|c|false|AI-Router のターンに yt-dlp のツール (yt_dlp_info / yt_dlp_search / yt_dlp_download) を出すか。yt-dlp は変換用の利用者・空の環境で、公開アドレスの 80/443 だけを通す中継を通して動く
AI_ROUTER_EXTRA_TOML|c||ai-router.toml の末尾にそのまま足す TOML ([groups.gpu1] の vram_mb、[harness] の mcp_servers・mcp_roots・mcp_timeout_seconds、[turns] の code_sandbox・http_request、[arbiter] など。docs/ai-router.md)。セットアップが書く表 ([upscale]・[harness] の searxng_url・[turns] の yt_dlp) とは、表ごと・キーごとに合わせ、同じキーはこちらが勝つ。TOML でなければセットアップが止まる
AI_ROUTER_URL|cb|!code|RAG-System が使う AI-Router の URL。書かなければ、同じ機械に AI-Router を入れるとき (INSTALL_AI_ROUTER) は http://127.0.0.1:$AI_ROUTER_LISTEN_PORT、入れないときは空 (AI の機能なし)。AI の機能は、このトークンで使えるものを AI-Router が答えたとおりに出す (docs/ai-router.md の capabilities)
AI_ROUTER_TOKEN|cb||RAG-System が AI-Router に出すトークン (air_...)。書かなければ、1 台に両方を入れたときは、セットアップが作った rag-system のトークン (コンテナの /etc/rag-system/ai-router-tokens/rag-system、root の 0600) を backend.env に書く。別の機械の AI-Router を使うときは、その管理者が作ったトークンを書く
INSTALL_BACKEND|c|true|バックエンド (Rust) をビルド・起動するか
INSTALL_FRONTEND|c|true|フロントエンドをビルドするか
INSTALL_AI_WORKER|c|true|AIサービス個別スイッチ (INSTALL_AI_*) の一括既定値
INSTALL_AI_YOMITOKU|c|$INSTALL_AI_WORKER|OCRサービス rag-yomitoku を有効化 (ポートは deploy/ai-services.json)
INSTALL_AI_FACE|c|$INSTALL_AI_WORKER|顔認識サービス rag-face を有効化 (ポートは deploy/ai-services.json)
INSTALL_AI_CLIP|c|$INSTALL_AI_WORKER|CLIP埋め込みサービス rag-clip を有効化 (ポートは deploy/ai-services.json)
INSTALL_AI_KOKORO|c|$INSTALL_AI_WORKER|読み上げサービス rag-kokoro (Kokoro TTS。ポートは deploy/ai-services.json。重み・声・UniDic の約 1.1GB を sha256 を確かめて取る)
INSTALL_AI_SEPARATOR|c|$INSTALL_AI_WORKER|音源の分離サービス rag-separator (UVR-MDX-NET。ポートは deploy/ai-services.json。重みは上流から取って sha256 を確かめる。リリースの束には入れない)
INSTALL_AI_WHISPER|c|$INSTALL_AI_WORKER|文字起こしサービス rag-whisper (ポートは deploy/ai-services.json、要INSTALL_BACKEND。RAG_NODE_ROLE=ai では whisper_service と変換の仲介 rag_convert_run だけを単体ビルドする)
INSTALL_OLLAMA|c|true|Ollama (チャット/キャプションLLM) をインストールするか
INSTALL_CODE_SANDBOX|c|false|AI チャットの run_code が走らせるコンテナの像 (deploy/code-sandbox、600MB 級) を作るか。使うかどうかは FS_CODE_SANDBOX_ENABLED (設定画面) で、像が無ければ画面は切り替えを出さない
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
FS_FRONTEND_SITE_DIR|cb|/var/lib/rag-system/frontend/current|公開しているフロントのサイトのディレクトリ (セットアップがビルドして置く。バックエンドは /share のページをここの index.html から作る)
FS_API_PORT|cbi|3000|バックエンド API のポート (コンテナ内。INTERNAL_BACKEND_API_URL の既定もこれから作る)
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
FS_AUDIO_SEPARATION_ENABLED|cb|true|音の分離 (UVR のモデルでボーカルと伴奏などに分ける) を有効にするか。false なら分離の行があっても分離と、伴奏を分離で作る吹き替えを出さない
FS_AI_CHAT_FULL_ACCESS_ENABLED|cb|true|AI チャットの「フルアクセス」(編集・移動・削除・取得・変換を確認なしで実行するモード) をユーザーが選べるようにするか。false なら全操作が都度確認になる。バックアップと編集前 read 強制はどちらでも効く
FS_AI_CHAT_YTDLP_ENABLED|cb|true|AI チャットに yt-dlp のツール (動画の情報・検索・ダウンロード) を出すか。オンでも、外部サイトへの要求は 1 回ずつ確認待ちになる。false ならツールの一覧から外す
FS_AI_CHAT_HTTP_REQUEST_ENABLED|cb|false|AI チャットに http_request (公開ウェブへ HTTP 要求を送る) を出すか。ポート 80/443 の公開アドレスだけに行け、変える要求と、会話が何かを読んだ後の GET は 1 回ずつ確認待ちになる。応答は 1 MB まで読み、テキストだけをモデルに渡す
FS_AI_CHAT_HTTP_ALLOW_HOSTS|cb||http_request の GET/HEAD を、会話が何かを読んだ後でも確認なしで通すホスト (カンマか空白区切り。*.example.com は example.com の下の名前)。変える要求は、書いても確認待ちのまま
FS_AI_CHAT_CUSTOM_INSTRUCTIONS_ENABLED|cb|true|AI チャットで、利用者ごとの指示 (設定の「AI チャットへの指示」) を会話のシステムプロンプトに入れるか。指示は規則・確認待ち・セキュリティの指示より下に置かれ、確認待ちは外せない。false なら誰の指示も使わない
FS_CODE_SANDBOX_ENABLED|cb|false|AI チャットの run_code (Python をコンテナで実行し、計算結果とグラフを返す) を使うか。docker と FS_CODE_SANDBOX_IMAGE の像が要る (像は INSTALL_CODE_SANDBOX=true でセットアップが作る)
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
FS_THUMBNAIL_FFMPEG_HWACCEL|cb|none|サムネイルの ffmpeg HWアクセラレーション (none=ソフトウェア (既定。1 フレームならこちらが速い) / auto=実プローブ / cuda / vaapi。値の意味は RAG_FFMPEG_HWACCEL と同じ)
RAG_FFMPEG_HWACCEL|cb|auto|メディア変換/フレーム抽出の ffmpeg HWアクセラレーション (auto=実プローブ / none / cuda / vaapi)
FS_PHOTO_EXPLORER_ENABLED|cb|true|写真エクスプローラ機能を有効にするか
PHOTO_FACE_DETECTION_ENABLED|cb|true|写真の顔検出を有効にするか
PHOTO_DERIVATIVE_GENERATION_ENABLED|cb|true|写真の派生画像 (プレビュー) 生成を有効にするか
PHOTO_HEIC_HIGH_QUALITY_ENABLED|cb|true|HEIC の高品質変換を有効にするか
PHOTO_PREVIEW_MAX_EDGE|cb|1280|プレビュー画像の最大辺ピクセル (SVG/PSD等のフォールバック用)
PHOTO_PREVIEW_WEBP_QUALITY|cb|80|プレビュー WebP の品質
PHOTO_PREVIEW_VIDEO_CRF|cb|63|動画プレビューの CRF (0〜63、大きいほど低画質で小さい。63 が最小)
PHOTO_SIMILARITY_DETECTION_ENABLED|cb|true|類似写真検出を有効にするか
PHOTO_SEMANTIC_SEARCH_ENABLED|cb|true|写真の意味検索 (CLIP テキスト→画像) を有効にするか
PHOTO_VIDEO_ANALYSIS_ENABLED|cb|true|動画のフレーム解析を有効にするか
PHOTO_PREVIEW_WORKERS|cb||プレビュー生成ワーカーの並列数 (空=CPU数から自動、上限4)
FS_ALLOW_SHARING|cb|true|ユーザー間共有を許可するか
FS_ALLOW_PUBLISHING|cb|true|外部公開リンクを許可するか
FS_SMB_ENABLED|cb|false|SMB (Samba) 共有を有効にするか
FS_SMB_SHARE_NAME|cb|rag|SMB 共有名
FS_DEFAULT_LANGUAGE|cb|ja|UI の既定言語
FS_OIDC_ADMIN_ROLES|cb|$OIDC_ADMIN_GROUP|管理者とみなす OIDC ロール (カンマ区切り。既定は OIDC_ADMIN_GROUP。片方だけ変えると管理者が誰もいなくなるので、別名にするときは両方を書く)
FS_CORS_ALLOWED_ORIGINS|cb||CORS で許可するオリジン (カンマ区切り。空=クロスオリジンを許可しない)
FS_WEBDAV_AUTH_CACHE_SECONDS|cb|60|WebDAV の認証結果をキャッシュする秒数
FS_UPLOAD_TEMP_DIR|cb|$RAG_CONTAINER_DATA_DIR/tmp/uploads|チャンクアップロードの一時ディレクトリ (プールと同じディスクに置くと取り込みが rename で済む。/tmp は tmpfs = メモリ)
FS_COLLABORA_INTERNAL_URL|cb|http://127.0.0.1:${APP_SERVICE_PORT}|バックエンドから見た Collabora の入口URL
FS_COLLABORA_UPSTREAM_URL|cb|http://127.0.0.1:$COLLABORA_PORT|Collabora の直結URL (バックエンドが cool.html を取り、Caddy が許した要求を中継する先)
FS_COLLABORA_ACCEPT_INVALID_CERTS|cb|false|Collabora へ接続するときサーバ証明書の検証を無効にする (自己署名証明書を張った構成用)
FS_EDITOR_COLLAB_MAX_BYTES|cb|8388608|テキストの共同編集で開けるファイルの上限バイト数 (超えるファイルには共同編集のセッションを作らない。プレビューで編集できるのも 8 MiB まで)
FS_WOPI_CALLBACK_URL|cb|http://host.docker.internal:${APP_SERVICE_PORT}|Collabora からの WOPI コールバックURL
QDRANT_URL|cbi|http://127.0.0.1:$QDRANT_PORT|Qdrant の接続URL
QDRANT_API_KEY|cbi|!secret:36|Qdrant の APIキー (自動生成。compose の qdrant と backend.env に渡す。/healthz だけはキー無しで通る)
RAG_COLLECTION_NAME|cbi|rag_units_v3|Qdrant のコレクション名
PHOTO_CLIP_COLLECTION_NAME|cb|photo_clip_v1|写真の画像ベクトル用 Qdrant コレクション名
AI_WORKER_LOCK|c|auto|AI ワーカーの venv に入れる一覧 (apps/ai-worker/locks)。auto は GPU から: NVIDIA の compute capability 7.5 以上は cuda、未満は cu126 (x86_64 だけ)、NVIDIA が無ければ cpu (AMD・Intel 向けの torch と onnxruntime は一覧が無い)
AI_WORKER_MAX_INFERENCE_BATCH|ca|16|AIサービスが 1 回の推論でまとめる最大件数
AI_WORKER_IDLE_RESTART_SECONDS|ca|600|完全アイドルがこの秒数続いたら自己再起動してメモリをOSへ返す (0以下=無効)
AI_WORKER_MODEL_IDLE_TIMEOUT|ca|120|読み込んだモデルをこの秒数使わなかったら外して (V)RAM を返す (0 以下=外さない)
AI_WORKER_MAX_IDLE_RSS_MB|ca|2048|アンロード後の RSS がこの MB を超えていたら自己再起動 (0=無効)
AI_WORKER_DROP_FILE_CACHE|ca|true|アンロード後にモデルファイルのページキャッシュを落とす
AI_WORKER_MODEL_CACHE_DIRS|ca||モデルキャッシュのディレクトリ (os.pathsep 区切り。空=~/.cache 配下の既定)
RAG_NATIVE_STACK_ROOT|cbiwl|/var/lib/rag-system/native-stack|native-stack (プレビルドバイナリ+モデル) のルート。コンテナの木の外で、セットアップは要る束だけを置く (木は毎回入れ替わる)
RAG_NATIVE_SOURCE_ROOT|cbiwl|$RAG_NATIVE_STACK_ROOT/native|native ソースツリーの場所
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
AI_IMAGE_UPSCALE_MODEL_ID|cb|caidas/swin2SR-lightweight-x2-64|UIで既定選択されるアップスケールモデル (IDは歴史的なHF名の固定カタログ6種。実行は realesrgan-ncnn-vulkan に対応付け。Anime x4 は xinntao/RealESRGAN_x4plus_anime_6B)
AI_IMAGE_UPSCALE_BINARY|cb|/usr/local/lib/realesrgan-ncnn-vulkan/realesrgan-ncnn-vulkan|realesrgan バイナリのパス (root だけが書ける場所。データディレクトリの中は不可)
AI_IMAGE_UPSCALE_MODEL_DIR|cb|/usr/local/lib/realesrgan-ncnn-vulkan/models|realesrgan モデルディレクトリ (root だけが書ける場所。データディレクトリの中は不可)
AI_IMAGE_UPSCALE_TILE_SIZES|cb|128,96,64|アップスケールのタイルサイズ候補
AI_IMAGE_UPSCALE_DEVICE_POLICY|cb|auto|アップスケールのデバイス選択ポリシー
AI_IMAGE_UPSCALE_ALLOW_CPU_FALLBACK|cb|false|GPU不可時に CPU で実行するか
LLAMA_CPP_BIN|cbiwl|$RAG_NATIVE_BINARY_ROOT|llama.cpp バイナリの探索ルート
LLAMA_CPP_BACKEND|cbiwl|auto|llama.cpp の計算バックエンド固定 (auto/cuda/hip/vulkan/openvino/cpu)
AI_EMBEDDING_NATIVE_BIN|cbiwl||llama-embedding バイナリの明示パス (空=自動探索)
LLAMA_CPP_LIBRARY_PATH|cbiwl||llama.cpp 共有ライブラリの明示パス (空=自動)
LLAMA_CPP_EMBEDDING_SERVER_HOST|cb|127.0.0.1|埋め込みサーバのバインドアドレス
LLAMA_CPP_EMBEDDING_SERVER_PORT|cb|$(ai_service_port embedding)|埋め込みサーバのポート (既定は deploy/ai-services.json の embedding)
LLAMA_CPP_EMBEDDING_SERVER_URL|cbiwl|http://${LLAMA_CPP_EMBEDDING_SERVER_HOST}:${LLAMA_CPP_EMBEDDING_SERVER_PORT}|バックエンドから見た埋め込みサーバURL
LLAMA_CPP_EMBEDDING_SERVER_API_KEY|cbi|!secret:36|埋め込みサーバ (llama-server) の APIキー (自動生成。埋め込みサーバには embedding.env の LLAMA_API_KEY で渡し、バックエンドと索引ワーカーが Bearer で付ける。/health と /v1/models だけはキー無しで通る)
AI_EMBEDDING_NATIVE_MODEL|cbi|$RAG_NATIVE_SOURCE_ROOT/llama.cpp/models/bge-m3-q8_0.gguf|埋め込みモデル (native-stack の llama の束と一緒に置く bge-m3)
AI_EMBEDDING_NATIVE_THREADS|cbi|4|埋め込みサーバのスレッド数
AI_EMBEDDING_NATIVE_CONTEXT|cbi|8192|埋め込みのコンテキスト長
AI_EMBEDDING_NATIVE_BATCH|cbi|8192|埋め込みのバッチサイズ
AI_EMBEDDING_NATIVE_UBATCH|cbi|8192|埋め込みのマイクロバッチサイズ
AI_EMBEDDING_NATIVE_GPU_LAYERS|cbi|999|GPU に載せるレイヤ数 (999=全部)
AI_OCR_DEVICE|cb|auto|OCR (YomiToku) のデバイス (auto / cpu / cuda:<番号>)。auto は空きメモリの多い GPU、CUDA が無ければ CPU
AI_ENDPOINTS|cb||AIサービスのエンドポイント表 (JSON配列: service/url/group/id。LLM 行 (ollama/openai/anthropic) は 1 行 1 モデルで model/label、openai・anthropic 行は任意で api_key、行ごとに benchmark (ダッシュボードで測るか)。行が持てる項目はサービスごとに決まる (設定画面の「AI バックエンド」)。service は deploy/ai-services.json の name)。AI のサービスを使えるかは、この表に行があるかで決まる。書かなければ、INSTALL_OLLAMA / INSTALL_AI_* で入れたサービスだけの表 (このホストの既定のポート) をバックエンドが作る
AI_SERVICES_DECLINED|cb||設定画面で表から外した、入れたサービスの名前 (空白かカンマ区切り)。保存した表には、あとから入れたサービスの行が無いので、ここに名前が無ければ既定の行を足す。AI_ENDPOINTS を環境に書いたときは、その表がそのまま使われる
AI_ASSIGNMENTS|cb||AI の用途の割り当て (JSON オブジェクト: chat に AI_ENDPOINTS の LLM の行の id か AI_MODEL_BUNDLES の束の id を 1 つ、caption・subtitle_translation に id の配列)。配列に複数書くと、空いている行に振り分ける。書かない用途は既定の行 (chat は最初の LLM の行。caption と subtitle_translation はチャットの行) を使う。caption を [] にするとキャプションを付けない。読み上げ・音の分離・画像生成・音楽生成は割り当てず、表にある行を全部使う
AI_MODEL_BUNDLES|cb||LLM の束 (JSON 配列: {id, label, members})。同じモデルと宣言した AI_ENDPOINTS の LLM の行の組を、名前 1 つで見せる。members は行の id (その順に試す)。id は行の id や別の束の id と重ねない。チャットのモデルの切り替えと AI_ASSIGNMENTS の chat に、行の id と同じように束の id を書ける。ターンの初めに、応答している行から、前のターンの行の枠が空いていればそれ、空いていなければ空いている行を選び、ターンの間は変えない
AI_TOOL_POLICY|cb||チャットが出すツールの方針 (JSON オブジェクト: {"providers": {名前: true/false}, "tools": {名前: true/false}})。providers は提供元 (builtin:files・builtin:photos・builtin:media・builtin:web・builtin:generate・builtin:code・builtin:agent、外部 MCP は mcp:<サーバー名>)、tools はツールの名前 (外部 MCP のツールは mcp__<サーバー>__<ツール>)。ツール自身の指定が提供元の指定に勝つ。書かないものは on。出すツールを減らすだけで、各ツールの設定のスイッチ (code_sandbox_enabled など) と MCP の allowTools・denyTools が先に効く。設定画面には出さない
AI_VECTOR_SIZE|cbi|1024|埋め込みベクトルの次元数
AI_YTDLP_ALLOW_PRIVATE_URLS|cb|false|yt-dlp でプライベートURLを許可するか。true なら URL の検査と、yt-dlp の通信を公開の web (80/443) だけに絞る中継の両方を外す
AI_CHAT_TRACE_ENABLED|cb|false|AIチャットのトレースログを有効にするか (既定 off: 全イベントを書き出すため)
AI_CHAT_TRACE_LOG_PATH|cb|$RAG_CONTAINER_DATA_DIR/logs/ai_chat_trace.log|トレースログのパス (絶対パス)
AI_CHAT_TRACE_INCLUDE_TEXT|cb|false|トレースに本文を含めるか
AI_CHAT_TRACE_PREVIEW_CHARS|cb|240|トレースのプレビュー文字数
AI_CHAT_TRACE_MAX_BYTES|cb|16777216|トレースログをローテーションするサイズ (バイト。世代は1つ保持するので最大2倍。0=無効)
AI_OLLAMA_NUM_CTX_MIN|cb|8192|Ollama の行に context_length が無いときのコンテキスト長の下限 (モデル自身の長さをこの範囲に収める)
AI_OLLAMA_NUM_CTX_MAX|cb|32768|同じく上限 (モデルが長さを言わないときはこの値)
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
AI_CHAT_FILES_MAX_BYTES_PER_USER|cb|21474836480|1 人の利用者がチャットに置けるファイル (添付・AI が作ったもの・送る前の録音) の合計の上限バイト数。超える添付と録音は断る。0 で検査しない
AI_CHAT_MAX_TURNS|cb|16|チャットのターン (1 回の答え) を同時に走らせる数の、全体の上限。超えて始めるターンは chat_busy (429) で断る。0 で検査しない
AI_CHAT_MAX_TURNS_PER_USER|cb|3|1 人の利用者がチャットのターンを同時に走らせる数の上限。超えて始めるターンは chat_busy (429) で断る。0 で検査しない
AI_LLM_SLOT_WAIT_SECONDS|cb|600|LLM の行の枠 (その行の max_parallel) が空くのを待つ上限の秒。枠は利用者ごとの順番で渡し、1 人が何本呼んでも、ほかの人が全部待たされることはない。過ぎた呼び出しは失敗にする
AI_CHAT_MAX_PARALLEL_READS|cb|4|モデルの 1 回の返事の中で続いて並ぶ読み取り系ツールを、同時に走らせる数の上限 (1〜16)。結果は呼び出しの順でモデルに返す。1 で 1 つずつ
AI_CHAT_MAX_PARALLEL_SUBAGENTS|cb|4|サブエージェント (task) を 1 回の呼び出しで同時に走らせる数の上限 (1〜8)。tasks に入れられる数もこれ
AI_YTDLP_MAX_FILE_MB|cb|2048|yt-dlp で取得するファイルの上限 (MB)
USER_JOB_DOWNLOADS_MAX_BYTES_PER_USER|cb|10737418240|1 人の利用者のジョブが、ダウンロード用に抱えられる出力の合計の上限バイト数 (終わったジョブの出力と、動いているジョブが確保した分)。超えるジョブは始めずに断る。0 で検査しない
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
AI_MCP_IDLE_SECONDS|cb|300|MCP サーバーへのつなぎを、使われないまま閉じるまでの秒
RAG_WORKER_ID|cbi||task_queue のリース所有者名 (空=rag-index-worker。1 バックエンドに複数のインデックスワーカーをぶら下げるときだけ変える)
AI_WEB_SEARCH_ENABLED|cb|true|チャットの web 検索 (組み込みの web_search、SearXNG を使う) を有効にするか
SEARXNG_VERSION|c|2026.9.20-2e624bed4@sha256:76f9ec5b3832921c8734c06c34248c9538d94a6cae0cf5e579fa5b41c8479789|SearXNG のイメージのタグ (tag@sha256:ダイジェスト。docker.io/searxng/searxng: の後ろに付く)
SEARXNG_PORT|c|8080|SearXNG のポート
SEARXNG_BASE_URL|c|http://127.0.0.1:${SEARXNG_PORT}/|SearXNG が自認する公開URL
SEARXNG_URL|cb|http://127.0.0.1:${SEARXNG_PORT}|バックエンドから見た SearXNG のURL
SEARXNG_TIMEOUT_SECONDS|cb|20|SearXNG 検索のタイムアウト秒
SEARXNG_USER_AGENT|cb|rag-system-searxng-rust/1.0|SearXNG へ送る User-Agent
PHOTO_AI_DEVICE_POLICY|ca|auto|写真AI (face/clip) のデバイス選択ポリシー
PHOTO_IMAGE_EMBEDDING_MODEL|cba|google/siglip2-base-patch16-256|画像埋め込みモデル (検索と類似判定で共用。多言語。変えたら全件索引し直す)
PHOTO_IMAGE_EMBEDDING_TRUST_REMOTE_CODE|ca|false|画像埋め込みモデルの読み込みで trust_remote_code を許すか
PHOTO_SEARCH_CLIP_MIN_SCORE|cb||写真検索で画像ベクトルの「当たり」とみなす最小コサイン (空=画像モデルの値。表に無いモデルを測るときに書く。下げると緩く、上げると厳しく)
PHOTO_SEARCH_CLIP_MIN_MEDIAN_RATIO|cb||写真検索で画像ベクトルの「当たり」とみなす、そのクエリ自身の中央値に対する倍率 (当たりの無いクエリを丸ごと落とす。空=画像モデルの値)
PHOTO_SEARCH_TEXT_MIN_SCORE|cb||写真検索でキャプション/OCR の「当たり」とみなす最小コサイン (空=テキストの埋め込みモデルの値)
RAG_SEARCH_MIN_DENSE_SCORE|cb||RAG 検索 (チャットの search_rag) でベクトルだけが見つけた hit を落とす最小コサイン (空=テキストの埋め込みモデルの値。字句が一致する hit は対象外。0 で無効。下げると緩く、上げると厳しく)
PHOTO_FACE_DET_SIZE|ca|640|顔検出の入力解像度
PHOTO_VIDEO_MAX_FRAMES|cb|3|動画から解析する最大フレーム数
PHOTO_VIDEO_KEYFRAME_MAX_FPS|cb|2.0|動画の索引に使うキーフレームの上限レート (動画1秒あたりの枚数。0で無制限。尺に対する上限ではない)
AI_INDEX_MAX_UNITS_PER_FILE|cb|2|1ファイルあたりの最大インデックスユニット数
AI_INDEX_MAX_IMAGE_PIXELS|cb|1572864|インデックス対象画像の最大ピクセル数
AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS|cb|60|動画インデックスのフレーム間隔秒 (シーン情報が無いときの既定。写真索引が済んでいればシーンから選ぶ)
AI_INDEX_VIDEO_MAX_CAPTION_FRAMES|cbi|12|1本の動画でビジョンモデルに説明させる最大フレーム数
AI_INDEX_BATCH_SIZE|cb|128|インデックスバッチのサイズ
SEPARATION_MAX_MINUTES|cb|30|音を分ける録音の長さの上限 (分)。これより長いものは断る
AI_INDEX_REMOTE_CONFIG_REFRESH_SECONDS|cbi|30|インデックスワーカーがバックエンドから設定を取り直す間隔 (秒)
AI_DOCUMENT_PDFTOTEXT_TIMEOUT_SECONDS|cbi|60|pdftotext のタイムアウト秒
AI_DOCUMENT_SOFFICE_TIMEOUT_SECONDS|cbi|60|soffice (Office→PDF 変換) のタイムアウト秒
OLLAMA_VERSION|c||Ollama の版 (空=async-setup.sh に sha256 ごと固定した版。ほかの版を書くと止まる: 版を変えるときは PINNED_OLLAMA_VERSION と PINNED_OLLAMA_SHA256 を更新する)
OLLAMA_HOST|cb|127.0.0.1:11434|Ollama サーバのバインド (host:port)。バックエンドは既定のエンドポイント表の Ollama の行をここに向ける
OLLAMA_MODELS|c|$RAG_CONTAINER_DATA_DIR/cache/ollama/models|Ollama モデルの保存先
OLLAMA_NO_CLOUD|c|1|Ollama のクラウド機能を無効化
OPENAI_API_KEY|cbi||OpenAI 互換 API の鍵 (エンドポイント行の api_key が空の openai 行すべてに使う。ローカル llama-server だけなら不要)
ANTHROPIC_API_KEY|cbi||Anthropic API の鍵 (エンドポイント行の api_key が空の anthropic 行すべてに使う)
INTERNAL_BACKEND_API_URL|cbi|http://127.0.0.1:${FS_API_PORT}/api/v1/worker|インデックスワーカーから見たバックエンドのワーカー用 API (公開サイトからは届かない)
SSSD_DOMAIN|c|authentik|sssd のドメイン名
SSSD_LDAP_URI|cb|ldap://127.0.0.1:389|SSSD と backend (WebDAV の認証) が接続する LDAP URI。ループバック以外は ldaps:// (平文の ldap:// はセットアップが止める)
SSSD_WAIT_TIMEOUT_SECONDS|c|900|sssd 起動待ちのタイムアウト秒
AUTHENTIK_BOOTSTRAP_PASSWORD|c|!secret:24|Authentik 初期管理者パスワード (自動生成)
AUTHENTIK_SECRET_KEY|c|!secret:60|Authentik のアプリ秘密鍵 (自動生成)
AUTHENTIK_PG_PASS|c|!secret:36|Authentik 用 PostgreSQL パスワード (自動生成)
OIDC_CLIENT_SECRET|c|!secret:36|OIDC クライアントシークレット (自動生成)
AUTHENTIK_LDAP_BIND_PASSWORD|c|!secret:24|LDAP バインドパスワード (自動生成)
FS_INTERNAL_API_TOKEN|cbi|!secret:36|ワーカー用の内部トークン (X-Internal-Token、自動生成)。/api/v1/worker に管理者 (uid 0) として通る万能鍵なので、AI ノードには配らない
FS_INTERNAL_TOKEN_ALLOW_PROXIED|cb|false|true で X-Internal-Token をリバースプロキシ経由の要求でも受け付ける (既定 false: 公開経路から内部トークンを使わせない)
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
AI_INSTALLED_SERVICES|x|!code|backend.env 導出値: 入れた AI サービスの name (空白区切り、INSTALL_OLLAMA / INSTALL_AI_* から)。AI_ENDPOINTS が無いとき、バックエンドはこの行だけの既定の表を作る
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
      '!code'|'!required'|'!secret:'*) continue ;;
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
  return 0
}

# 自動生成される秘密 (!secret) の設定名一覧
settings_secret_names() {
  local name dests default rest
  while IFS='|' read -r name dests default rest; do
    [[ "$default" == '!secret:'* ]] && printf '%s\n' "$name"
  done < <(settings_table)
  return 0
}

# 秘密のうち、このノードの役割で持つもの (PA-162)。AI ノードが持つのは
# 埋め込みサーバーの鍵 (LLAMA_CPP_EMBEDDING_SERVER_API_KEY。AI-Router が行の鍵として
# 持つ) だけ。AI-Router のトークンは AI-Router 自身が作り (ハッシュしか持たない)、
# ここに秘密は無い。ほかの秘密 (FS_INTERNAL_API_TOKEN は uid を選べる万能鍵、
# FS_COOKIE_KEY はセッションを作れる鍵) を AI ノードに置くと、1 台の侵害が
# メインノードの侵害になる。
role_secret_names() {
  if [[ "${RAG_NODE_ROLE:-full}" == "ai" ]]; then
    printf '%s\n' LLAMA_CPP_EMBEDDING_SERVER_API_KEY
  else
    settings_secret_names
  fi
  return 0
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

# ============================================================== settings ====
# 設定リファレンス。レジストリ表 (settings_table) から自動生成するので
# 実装と一覧が乖離しない。
#   ./async-setup.sh settings          一覧表示
#   ./async-setup.sh settings --toml   コメント付き TOML リファレンスを出力
cmd_settings() {
  local mode="${1:-list}"
  local name dests default desc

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
          '!required') default='(必須)' ;;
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
          '!required') default='(必須)' ;;
          '')          default='(空)' ;;
        esac
        printf '%s [%s] 既定: %s\n    %s\n' "$name" "$dests" "$default" "$desc"
      done < <(settings_table)
      ;;
  esac
}
