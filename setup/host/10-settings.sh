# shellcheck shell=bash
# The settings' table (every setting's name, where it goes, its default and its
# description), what follows from it, and `./async-setup.sh settings`.

# =============================================================================
# 設定レジストリ (Single Source of Truth)
#
# 全設定を1行1設定で定義する: NAME|書き込み先|デフォルト|説明
#   書き込み先: h=ホストのみ / c=コンテナへ伝搬 (/root/rag-dev.env)
#               b=backend.env にも書く (rag-backend)
#               i=index-worker.env にも書く (rag-index-worker)
#               x=特殊 (専用ロジックで生成される。文書化のための行)
#               i は、そのプロセスが読む名前にだけ付ける。各ユニットは
#               自分の env ファイルしか読まないので、付けなければ値は届かず、付けすぎれば
#               要らない値 (鍵を含む) が届く (security-review-2026-10-06.md SR-37)。
#               RAG-System は AI を動かさない (AI の機能は別の機械の AI-Router が出す)。
#               AI-Router のサービスや GPU を入れる設定はここに無く、つなぐ先
#               (AI_ROUTER_URL・トークン) だけがある。run_code の仲立ちは AI でなく、
#               AI_CHAT_CODE_SANDBOX が入れる (setup/container/65-code-sandbox.sh)。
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
FRONT_PROXY_ADDRESSES|c||前に置いた TLS を終端するプロキシの、このホストから見た送信元のアドレス (カンマか空白区切りの IP アドレス。範囲は書けない)。ここからの要求だけ X-Forwarded-For を利用者のアドレスとして信じる。空=どこからのものも信じず、繋いできた相手を利用者のアドレスとする
APP_SERVICE_PORT|c|28080|アプリのホスト公開ポート (Caddy への proxy)
AUTHENTIK_SERVICE_PORT|c|29000|Authentik のホスト公開ポート
APP_PUBLIC_URL|cb|http://$PUBLIC_BIND_ADDRESS:$APP_SERVICE_PORT|アプリの公開URL (ブラウザがアクセスするURL。バックエンドはログアウト後の戻り先にも使う。既定は待ち受けのアドレスとポート)
AUTHENTIK_PUBLIC_URL|c|http://$PUBLIC_BIND_ADDRESS:$AUTHENTIK_SERVICE_PORT|Authentik (認証基盤) の公開URL (既定は待ち受けのアドレスとポート)
ENABLE_GPU|h|auto|GPUパススルー (auto/none/1/GPU UUID/JSON指定)。動画の変換 (ffmpeg の NVENC・VAAPI) のため。AI の GPU は AI-Router のコンテナのもの
DEV_SOURCE_DIR|h|$SCRIPT_DIR|devモードでコンテナにマウントするリポジトリのパス
DEV_FRONTEND_PORT|c|5173|devモードの Vite dev サーバポート
RAG_DATA_DIR|h||ホスト側データディレクトリ (空=LXDストレージに保存)
ALLOW_DATA_MOUNT_CHANGE|h|false|true のときだけ、コンテナの既存のデータのマウント (rag-data) を外す・別のディレクトリに差し替える。RAG_DATA_DIR が空になった・変わったのに false なら止まる (設定の取り違えで、空のデータディレクトリのまま全サービスが作り直されるのを防ぐ)
RAG_CONTAINER_DATA_DIR|c|/srv/rag-data|コンテナ内のデータディレクトリ
AI_ROUTER_URL|cb||RAG-System が使う AI-Router の URL。AI-Router は別のコンテナ (別の機械でもよい。sskrc/ai-router のインストーラが作る) で動き、この設定は、そこへつなぐ先を渡すだけ。空なら AI の機能なし (ファイル・写真・変換は動く)。AI の機能は、このトークンで使えるものを AI-Router が答えたとおりに出す
AI_ROUTER_ALLOW_PLAINTEXT|cb|false|AI_ROUTER_URL に、ほかの機械の平文の http:// のアドレスを許すか。既定は断る (トークンと、利用者が AI に送る内容が暗号化されずに流れるため)。TLS の無い閉じた LAN を運用者が信頼するときだけ true にする。同じ機械の 127.0.0.1 には要らない
AI_ROUTER_TOKEN|cb||RAG-System が AI-Router に出すトークン (air_...)。AI-Router 側で作ったもの (AI-Router のインストーラが rag-system のトークンとして渡す)。空なら AI の機能なし
AI_ROUTER_WORKER_TOKEN|cb||インデックスのワーカー (rag-index) が AI-Router に出すトークン (air_...)。AI-Router 側で作った、インデックスが呼ぶモデルだけを使える別のトークン (rag-index)。空ならインデックスの AI の段は待つ。AI_ROUTER_TOKEN にはならない
INSTALL_BACKEND|c|true|バックエンド (Rust) をビルド・起動するか
INSTALL_FRONTEND|c|true|フロントエンドをビルドするか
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
AI_CHAT_CONFIRM_ROUTER_READS|cb|true|AI チャットで、AI-Router が動かすモデルのファイルの読み取り (一覧・読む・検索・表示) に、利用者の確認を待つか。モデルが AI-Router の別の機械で動いていることがあるため既定は確認する。false なら確認なしで進む。外部 API のモデルは、その接続の confirm_reads に従う
FS_AI_CHAT_CUSTOM_INSTRUCTIONS_ENABLED|cb|true|AI チャットで、利用者ごとの指示 (設定の「AI チャットへの指示」) を会話のシステムプロンプトに入れるか。指示は規則・確認待ち・セキュリティの指示より下に置かれ、確認待ちは外せない。false なら誰の指示も使わない
FS_AI_CHAT_MEMORY_ENABLED|cb|true|AI チャットが、利用者について言われたこと・「覚えて」と頼まれたことを会話をまたいで覚え (モデルの道具 memory_save・memory_forget)、その人の会話のシステムプロンプトに入れるか。利用者は会話の一覧の下の「メモリー」で見て消せる。false なら誰の覚え書きも使わず、新しく覚えない (覚え書きは消えない)
FS_AI_CHAT_SCHEDULES_ENABLED|cb|true|AI チャットの定期実行 (利用者が決めた時刻に、サーバーが予定の会話で依頼を送り、画面がなくても答えさせる。モデルの道具 schedule_create・schedule_list・schedule_delete と、会話の一覧の下の「定期実行」) を使えるようにするか。確認待ちの操作は実行されず、会話でカードが待つ。false なら予定は動かず、新しく作れない
FS_EXTERNAL_SERVICES|cb||ビューアとサーバーが外部ホストへ出るのを許可するかとその宛先 (JSON: enabled/services/drawioUrl/plantumlUrl/mapTileUrl/mapTileAttribution/soundfontUrl/geocodingUrl)。空=既定 (draw.io / plantuml.com / OpenStreetMap / WebAudioFont / nominatim.openstreetmap.org)。geocodingUrl はサーバーが写真の GPS 座標 (小数 5 桁) を送る逆ジオコーディングの宛先で、services.geocoding=false か空欄で止まる。閉域網では {"enabled":false} にすると各ビューアが無言で失敗せず理由を表示し、逆ジオコーディングも送らない
FS_YOMITOKU_OCR_ENABLED|cb|true|Yomitoku OCR を有効にするか
FS_WHISPER_TRANSCRIPTION_ENABLED|cb|true|Whisper 文字起こしを有効にするか
FS_AUDIT_LEVEL|cb|write|FUSE 監査ログの粒度 (off / write=変更操作のみ / all=lookup・open・read・access も記録。all は読み取り 1 回ごとに 1 行増える)
FS_ATTR_TTL_SECONDS|cb|1|FUSE がカーネルに許すメタデータ (dentry / 属性) キャッシュの秒数。既定 1 は意図的に短い — Web API / WebDAV / SMB / ワーカーも同じメタデータを書き、書いてもカーネルのキャッシュは無効化されないため、この値がマウントとそれらの食い違う最大時間になる。マウントが唯一の書き手である構成でだけ上げる (getattr / lookup が 1 回ごとに 3 クエリ引くので、読み取り中心の木ではメタデータ問い合わせが桁で減る)。上限 3600
FS_ATTR_CACHE_PRIVATE|cb|false|dentry と属性を FS_ATTR_TTL_SECONDS の間カーネルにキャッシュさせるか。カーネルのキャッシュは全ユーザー共有で、既定 false では他人の名前を当てたユーザー (アプリの利用者でないローカルのアカウントを含む) に存在・大きさ・時刻が見えないように毎回問い合わせる (lookup / stat が数倍〜数十倍遅くなる)。ACL で * に Read のあるものも同じ (* が当たるのはアプリの利用者だけのため)。マウントを使うユーザーが 1 人だけの構成で true にする。無認証の構成でも同じ (運用者が引いた名前を、ほかのローカルのアカウントがキャッシュから stat できるため)
FS_LOG_FORMAT|cbi|text|バックエンド/ワーカーのログ形式 (text=人が読む形式 / json=tracing の JSON フォーマッタ)。レベルは RUST_LOG (既定 info)
RAG_AUDIT_LOG_RETENTION_DAYS|cb|365|監査ログを保持する日数 (これより古い行は起動時に削除)
FS_THUMBNAIL_WORKERS|cb||サムネイル生成の並列数 (空=自動)
FS_MEDIA_JOB_SLOTS|cbi||ffmpeg/ImageMagick を同時に走らせる本数 (空=CPU数の半分、2〜8)。変換ツール(画像→動画/音声)が最優先で (ただし枠の半分まで)、その次がサムネイル・プレビュー、最後がRAG/インデックスの抽出
FS_THUMBNAIL_FFMPEG_HWACCEL|cb|none|サムネイルの ffmpeg HWアクセラレーション (none=ソフトウェア (既定。1 フレームならこちらが速い) / auto=実プローブ / cuda / vaapi。値の意味は RAG_FFMPEG_HWACCEL と同じ)
RAG_FFMPEG_HWACCEL|cb|auto|メディア変換/フレーム抽出の ffmpeg HWアクセラレーション (auto=実プローブ / none / cuda / vaapi)
FS_PHOTO_EXPLORER_ENABLED|cb|true|写真エクスプローラ機能を有効にするか
PHOTO_FACE_DETECTION_ENABLED|cb|true|写真の顔検出を有効にするか
PHOTO_DERIVATIVE_GENERATION_ENABLED|cb|true|写真の派生画像 (プレビュー) 生成を有効にするか
PHOTO_HEIC_HIGH_QUALITY_ENABLED|cb|true|ブラウザで開けない画像 (HEIC・JPEG XR・JPEG XL・EXR・DDS) の原寸の PNG (高品質) を作るか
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
FS_APP_INTERNAL_URL|cb|http://127.0.0.1:${APP_SERVICE_PORT}|バックエンドから見たアプリの入口URL (チャットの view_file が、ファイルを描くページの画面をここから取る)
FS_COLLABORA_INTERNAL_URL|cb|http://127.0.0.1:${APP_SERVICE_PORT}|バックエンドから見た Collabora の入口URL
FS_COLLABORA_UPSTREAM_URL|cb|http://127.0.0.1:$COLLABORA_PORT|Collabora の直結URL (バックエンドが cool.html を取り、Caddy が許した要求を中継する先)
FS_COLLABORA_ACCEPT_INVALID_CERTS|cb|false|Collabora へ接続するときサーバ証明書の検証を無効にする (自己署名証明書を張った構成用)
FS_EDITOR_COLLAB_MAX_BYTES|cb|8388608|テキストの共同編集で開けるファイルの上限バイト数 (超えるファイルには共同編集のセッションを作らない。プレビューで編集できるのも 8 MiB まで)
FS_WOPI_CALLBACK_URL|cb|http://host.docker.internal:${APP_SERVICE_PORT}|Collabora からの WOPI コールバックURL
QDRANT_URL|cbi|http://127.0.0.1:$QDRANT_PORT|Qdrant の接続URL
QDRANT_API_KEY|cbi|!secret:36|Qdrant の APIキー (自動生成。compose の qdrant と backend.env に渡す。/healthz だけはキー無しで通る)
RAG_COLLECTION_NAME|cbi|rag_units_v3|Qdrant のコレクション名
PHOTO_CLIP_COLLECTION_NAME|cb|photo_clip_v1|写真の画像ベクトル用 Qdrant コレクション名
AI_OCR_DEVICE|cb|auto|OCR (YomiToku) のデバイス (auto / cpu / cuda:<番号>)。auto は空きメモリの多い GPU、CUDA が無ければ CPU
AI_ASSIGNMENTS|cb||AI の用途の割り当て (JSON オブジェクト: chat に AI-Router の GET /v1/models の id (行の id か束の名前) を 1 つ、caption・subtitle_translation に id の配列)。AI_ENDPOINTS の表の id ではない。要求は model にその id をそのまま入れ、行・束の解決は AI-Router がする。配列に複数書くと、落ちていない最初の 1 つに頼む。書かない用途は既定 (chat は AI-Router が答えている最初の束か行。caption と subtitle_translation は、チャットのモデルが公開 API でない行ならそれ、そうでなければ公開 API でない最初の行)。caption を [] にするとキャプションを付けない。AI-Router に無い id は飛ばして既定に戻る。読み上げ・音の分離・画像生成・音楽生成は割り当てず、AI-Router が選ぶ
AI_TOOL_POLICY|cb||チャットが出すツールの方針 (JSON オブジェクト: {"providers": {名前: true/false}, "tools": {名前: true/false}})。providers は提供元 (このアプリ自身のツールの分類 app:files・app:photos、チャットサーバーの builtin:media・builtin:web・builtin:generate・builtin:code・builtin:agent、チャットサーバーの MCP は mcp:<サーバー名>)、tools はツールの名前 (チャットサーバーの MCP のツールは mcp__<サーバー>__<ツール>)。ツール自身の指定が提供元の指定に勝つ。書かないものは on。出すツールを減らすだけで、チャットサーバーのツールはアプリのトークンの方針が許す中でしか出ない (提供元を off にするか、off の提供元のうち 1 つを名前で残すかで、on の提供元から 1 つだけ外すのはチャットサーバーのトークンの方針で行う。チャットサーバーのツールを名前で off にしても効かず、ログに警告が出る)。提供元を off にしていて、チャットサーバーの答えがまだ無い間は、ターンを断る。設定画面には出さない
AI_VECTOR_SIZE|cbi|1024|埋め込みベクトルの次元数
AI_CHAT_HISTORY_MESSAGES|cb|40|1 ターンのプロンプトに積む過去メッセージの上限 (0=履歴なし)。実際に積むのは、窓の半分からシステムプロンプト・ツール定義・今回の発言を引いた残りに入る分
AI_CHAT_MAX_SESSIONS_PER_USER|cb|200|1 ユーザーが保持できる会話数 (超えた分は古い順に消える。ピン留めは対象外)
AI_CHAT_EMPTY_SESSION_TTL_SECS|cb|3600|1 度も発言のない会話を消すまでの秒数
AI_GREP_TOOL_TIME_BUDGET_MS|cb|8000|AI チャットの grep_files が 1 回の走査に使える最大時間 (ミリ秒)。超えた分は「一部の結果」として返す
AI_CHAT_DIRECT_IMAGE_INPUT|cb|true|画像ファイルと動画のフレーム (video_frames) をテキスト化せず LLM 入力へ直接添付する
AI_CHAT_DIRECT_IMAGE_MAX_BYTES|cb|20971520|直接添付する画像の上限バイト数 (縮小したコピーの大きさ。元の画像はこの値と 64MB の大きい方まで読む)
AI_OFFICE_ENABLED|cb|true|Collabora の AI アシスタントを AI-Router で答える (開いた利用者として)。インストーラが coolwsd の ai.* を書く
AI_OFFICE_KEY|cb|!secret:36|Collabora の AI アシスタントがこのサーバーに頼むときの鍵 (自動生成。coolwsd の ai.api_key と backend.env に渡す)
AI_OFFICE_MODEL|cb||Collabora の AI アシスタントに答えるモデル (AI-Router の行)。空ならチャットの既定 (道具を呼べるとき)、だめなら道具を呼べる行
AI_CHAT_ATTACHMENT_MAX_BYTES|cb|5368709120|チャットに添付できるファイル 1 件の上限バイト数 (合計は AI_CHAT_FILES_MAX_BYTES_PER_USER まで)
AI_CHAT_FILES_MAX_BYTES_PER_USER|cb|21474836480|1 人の利用者がチャットに置けるファイル (添付・AI が作ったもの・送る前の録音) の合計の上限バイト数。超える添付と録音は断る。0 で検査しない
AI_CHAT_MAX_TURNS|cb|16|チャットのターン (1 回の答え) を同時に走らせる数の、全体の上限。超えて始めるターンは chat_busy (429) で断る。0 で検査しない
AI_CHAT_MAX_TURNS_PER_USER|cb|3|1 人の利用者がチャットのターンを同時に走らせる数の上限。超えて始めるターンは chat_busy (429) で断る。0 で検査しない
AI_CHAT_DIALOGUE_ENABLED|cb|true|チャットの通話で、AI-Router が dialogue (全二重の音声対話。haru-server の Haru-4B) を出すときは、文字起こし・チャット・読み上げの代わりにそのモデルと直接話す。false なら今までの通話のまま (AI のモデルは入れない)
AI_CHAT_DIALOGUE_PERSONA|cb|20歳の大学2年生。明るく好奇心旺盛で、カフェ巡りと音楽が好き。最近は料理にも凝っている。普段はフランクで親しみやすく、友達とは冗談も言い合う。相手の話をよく聞き、気になったことはすぐ質問する。自分の体験や意見も積極的に話し、話題が途切れたら自分から新しい話題を振る。|対話モードのモデルへのカード: 人格 (1,000 文字まで)。指示 (「あなたは〜しなさい」) でなく、人物の説明 (年齢・趣味・興味・話し方) を書く。モデルはその人物として話すので、話の材料が無いと黙る
AI_CHAT_DIALOGUE_NAME|cb|ハル|対話モードのモデルへのカード: 名前
AI_CHAT_DIALOGUE_GENDER|cb|female|対話モードのモデルへのカード: 性別 (female / male。空で指定しない)
AI_CHAT_DIALOGUE_BACKCHANNEL|cb|mid|対話モードのモデルへのカード: 相づちの多さ (low / mid / high。空で指定しない)
AI_CHAT_DIALOGUE_RELATIONSHIP|cb|相手とは仲の良い友達。|対話モードのモデルへのカード: 相手との関係
AI_CHAT_DIALOGUE_SITUATION|cb|電話で気軽に雑談している。話題は決めず、お互いに質問や相槌、ツッコミを交えながら自然に会話を続ける。|対話モードのモデルへのカード: 場面
AI_CHAT_DIALOGUE_VOICE|cb||対話モードの声 (haru-server の設定にある声の名前。空で既定の声)
AI_CHAT_CODE_SANDBOX|cb|true|チャットの run_code (モデルの Python を gVisor の入れ物で動かす) を入れて出すか。true なら Docker・gVisor (runsc)・像 rag-sandbox-code:1・仲立ち (rag-sandbox-broker) を入れる (AI のモデルではない。Docker はコンテナの中で動くので security.nesting が要る)。入れたあとも、仲立ちが実行できると答えるときだけ出る
AI_CHAT_HTTP_REQUEST|cb|false|チャットの http_request (モデル自身が公開サイトへ出す要求) を出すか
AI_CHAT_HTTP_ALLOW_HOSTS|cb||何かを読んだあとでも確認なしで読める http_request の行き先。名前と、2 ラベル以上の *.名前 をカンマか空白で区切る
AI_CHAT_BROWSER|cb|true|チャットのブラウザ (browser_* ツールと、会話の画面のライブのブラウザ欄) を出すか。サーバーで利用者ごとに Chromium を動かす (ログインが要る構成だけ)
AI_CHAT_HOST_CALL_SECONDS|cb|600|チャットのターンが、アプリ側のツール (ファイルのツール) の答えを待つ秒数
AI_CHAT_PARALLEL_READS|cb|4|モデルの 1 回の返信が同時に走らせる読み取りツールの数 (1〜16)
AI_CHAT_PARALLEL_SUBAGENTS|cb|4|task の 1 回の呼び出しが同時に走らせるサブエージェントの数 (1〜8)
AI_CHAT_YT_DLP|cb|false|チャットの yt_dlp_* (モデルが選んだサイトへ要求を出す) を出すか
AI_CHAT_YT_DLP_PROGRAM|cb||yt-dlp の実行ファイル (絶対パス)。空なら yt-dlp、なければ python3 -m yt_dlp
AI_CHAT_MEDIA_RUNS|cb|2|チャットのツールが ffmpeg・yt-dlp を同時に走らせる数 (この機械全体)
AI_CHAT_MEDIA_RUNS_PER_USER|cb|1|チャットのツールが ffmpeg・yt-dlp を同時に走らせる数 (1 人の利用者)
AI_CHAT_SEARXNG_URL|cb||web_search が聞く、この機械の SearXNG の URL。空なら AI-Router の検索を通る
AI_CHAT_WEB_SEARCH|cb|true|false で web_search を一切出さない (SearXNG も AI-Router の検索も)
AI_CHAT_SEARXNG_USER_AGENT|cb|rag-system-search/1|SearXNG への要求の User-Agent
AI_CHAT_SEARXNG_TIMEOUT_SECONDS|cb|20|SearXNG への要求の秒数の上限
AI_CHAT_MCP_SERVERS|cb||チャットが使える外部の MCP サーバー。MCP クライアントの mcpServers と同じ形の JSON ({"名前": {"command": "...", "args": [...]}})。env に鍵を書けるので秘密として扱う。画面は管理者の設定 (別の段)
AI_CHAT_CONNECTIONS|cb||チャットのモデルを AI-Router のほかに呼ぶ外部 API。JSON の配列 [{"name": "cloud", "kind": "openai" か "anthropic", "url": "https://.../v1", "api_key": "...", "confirm_reads": false, "models": [{"id": "gpt", "model": "API での名前", "images": true}]}]。鍵を持つので秘密として扱う。全員が使える。name は router にしない
AI_CHAT_MCP_ENABLED|cb||MCP サーバーのうちチャットが使うものの名前 (カンマか空白区切り)。空なら AI_CHAT_MCP_SERVERS の全部
AI_CHAT_MCP_IDLE_SECONDS|cb|300|誰も使わない MCP サーバーへの接続を閉じるまでの秒数
AI_CHAT_MCP_TIMEOUT_SECONDS|cb|20|MCP サーバーへの 1 回の要求の秒数の上限
AI_CHAT_MCP_CACHE_SECONDS|cb|60|MCP サーバーのツールの一覧を覚えておく秒数
AI_CHAT_MCP_ROOTS|cb||MCP サーバーに root として教えるディレクトリ (絶対パス、カンマか空白区切り)
AI_CHAT_AGENT_MAX_STEPS|cb|40|チャットの 1 ターンの最大の手数 (0 で制限なし)
AI_CHAT_SUBAGENT_MAX_STEPS|cb|12|サブエージェントの最大の手数
AI_CHAT_SANDBOX_BROKER|cb|/run/rag-sandbox-broker.sock|run_code の仲立ち (sandbox broker) のソケット (絶対パス)
AI_CHAT_SANDBOX_TIMEOUT_SECONDS|cb|30|run_code の 1 回の実行が仲立ちに求める秒数 (仲立ちの上限の内側)
AI_CHAT_SANDBOX_MEMORY_MB|cb|1024|run_code の 1 回の実行が仲立ちに求めるメモリ (MB。仲立ちの上限の内側)
AI_CHAT_SANDBOX_CONCURRENT|cb|2|run_code を同時に走らせる数 (この機械全体。仲立ちの concurrent と、バックエンドの上限)
AI_CHAT_SANDBOX_CONCURRENT_PER_USER|cb|1|run_code を同時に走らせる数 (1 人の利用者)
AI_CHAT_ENGINE_FILES_TOTAL_MB|cb|10240|チャットのターンが一時的に預かるファイル (利用者が渡したもの・ツールが作ったもの) の置き場全体の大きさ (MiB)
AI_CHAT_ENGINE_FILE_MAX_MB|cb|5120|その置き場に置ける 1 ファイルの大きさの上限 (MiB)
AI_CHAT_ENGINE_FILES_TTL_SECONDS|cb|86400|その置き場がファイルを預かる秒数。過ぎたものは消える (残したいものは会話のファイルとして写される)
FS_BROWSER_IDLE_MINUTES|cb|10|チャットのブラウザ (サーバーで利用者ごとに動く Chromium) を、使われず見られてもいない状態が何分続いたら止めるか。止めてもプロファイル (ログインの状態) は残る
FS_BROWSER_MAX_RUNNING|cb|4|同時に動かすチャットのブラウザの数 (利用者の数)。超えると、いちばん長く使われていないものを止める
FS_BROWSER_MEMORY_MB|cb|2048|チャットのブラウザ 1 つが使えるメモリ (MiB、cgroup の memory.max)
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
RAG_WORKER_ID|cbi||task_queue のリース所有者名 (空=rag-index-worker。1 バックエンドに複数のインデックスワーカーをぶら下げるときだけ変える)
PHOTO_SEARCH_CLIP_MIN_SCORE|cb||写真検索で画像ベクトルの「当たり」とみなす最小コサイン (空=画像モデルの値。表に無いモデルを測るときに書く。下げると緩く、上げると厳しく)
PHOTO_SEARCH_CLIP_MIN_MEDIAN_RATIO|cb||写真検索で画像ベクトルの「当たり」とみなす、そのクエリ自身の中央値に対する倍率 (当たりの無いクエリを丸ごと落とす。空=画像モデルの値)
PHOTO_SEARCH_TEXT_MIN_SCORE|cb||写真検索でキャプション/OCR の「当たり」とみなす最小コサイン (空=テキストの埋め込みモデルの値)
RAG_SEARCH_MIN_DENSE_SCORE|cb||RAG 検索 (チャットの search_rag) でベクトルだけが見つけた hit を落とす最小コサイン (空=テキストの埋め込みモデルの値。字句が一致する hit は対象外。0 で無効。下げると緩く、上げると厳しく)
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
FS_UPLOAD_MIN_FREE_BYTES|cb|1073741824|書き込み先のディスクに残す空きの下限バイト数 (アップロードを置くデータディレクトリのほか、チャットの音声・動画と添付を置くプールの ai-chat-uploads / ai-chat-attachments の下のディスクも別々に測る)。下回るアップロード・チャットの受け取りと、サーバー側のコピー・変換・高解像度化・AI の編集前バックアップは 507 で断る (変換は実行中も見る)。0 で検査しない
FS_SHARE_UPLOAD_MAX_BYTES|cb|10737418240|書き込みを許した共有 1 つが受け取れる合計の上限バイト数。超えるアップロードは 507
FS_SHARE_UPLOAD_MAX_FILES|cb|10000|書き込みを許した共有 1 つが受け取れるファイル数の上限
FS_ARCHIVE_EXTRACT_MAX_BYTES|cb|268435456|アーカイブ内プレビューで展開する 1 エントリの上限バイト数 (zip bomb 対策)
FS_CONVERTER_TASKS_MAX|cb|2048|変換器 (ffmpeg・ImageMagick・exiftool など) をまとめて入れる cgroup のタスク数の上限 (pids.max)。乗っ取られた変換器がバックエンドの cgroup をタスクで埋めて、バックエンドがスレッドを作れなくなるのを防ぐ。rag-backend のユニットが cgroup を委譲しているとき (Delegate=yes) だけ効く。索引ワーカーと文字起こしサービスの変換 (rag-convert@) には 1 回ごとの上限として効く
FS_CONVERTER_MEMORY_MAX|cb|8G|変換器をまとめて入れる cgroup のメモリの上限 (memory.max)。数に K / M / G / T を付けるか max。FS_CONVERTER_TASKS_MAX と同じく、委譲しているときだけ効き、rag-convert@ には 1 回ごとの上限として効く
FS_HEAVY_READ_SLOTS|cb|4|1 要求で大きなメモリや CPU を使う処理 (アーカイブの一覧と中身の取り出し・SQLite のプレビュー・公開の写真共有の人物の集計・ROM の判定) を同時に走らせる数の上限。空かなければ 10 秒待って 503
FS_HEAVY_READ_PER_SOURCE|cb|2|重い読みの枠のうち、1 つの接続元 (IPv6 は /64) が同時に持てる数。公開共有を通る要求は、共有ごとにも (これより 1 つ多い数、ただし枠の全部は取らせない) 数える。超えた要求は、自分の持ち分が空くまで待ち、10 秒で 503
FS_ZIP_STREAM_SLOTS|cb|16|ZIP の流し出し (フォルダ・選択・アルバムの一括ダウンロード) を同時に走らせる数の上限。長く続くので重い読みの枠とは別に数え、1 つの接続元には 1/4、1 つの共有には 1/2 まで。空かなければ 10 秒待って 503
FS_STREAM_STALL_SECS|cb|120|流し出しの本体 (アーカイブの中身・ZIP) を相手が受け取らないまま待つ秒数の上限。超えたら接続を切って枠を返す。受け取っている相手は遅くても切らない

# --- 以下は生成ファイル内で専用ロジックが書き込む項目 (文書化のみ) ---
FS_COOKIE_SECURE|cb|!code|認証クッキーの Secure 属性 (空=APP_PUBLIC_URL が https なら true)
MALLOC_ARENA_MAX|x|2|backend.env / index-worker.env 固定値: glibc malloc アリーナ数制限 (解放済みメモリを OS へ返すため。backend は画像デコード後の arena 残留 700MB を実測して追加)
FS_NO_AUTH_ALLOWED|x|!code|backend.env 導出値: 設定画面の認証のスイッチを無効にできる構成か。PUBLIC_BIND_ADDRESS がループバックか、ALLOW_NO_AUTH_REMOTE=true のときだけ true (設定画面では、認証を有効から無効へは切り替えられない)
FS_ENV_DEFAULTED|x|!code|backend.env 導出値: 運用者が書かず既定値で埋めた設定の名前 (空白区切り)。バックエンドは設定 DB に無い値だけをこれで埋め、管理画面で保存した値には重ねない
FS_OIDC_ISSUER_URL|x|!code|backend.env 導出値: AUTHENTIK_PUBLIC_URL から生成
FS_OIDC_CLIENT_ID|x|!code|backend.env 導出値: OIDC_CLIENT_ID の別名
FS_OIDC_CLIENT_SECRET|x|!code|backend.env 導出値: OIDC_CLIENT_SECRET の別名
FS_OIDC_REDIRECT_URL|x|!code|backend.env 導出値: APP_PUBLIC_URL/api/auth/callback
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

# 指定の書き込み先 (h/c/b/i) を持つ設定名を表の順で出力する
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
#   コンテナと、各サービスの env ファイル (backend.env・index-worker.env) の
#   すべてへ伝搬できる。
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
      printf '設定一覧 (書き込み先: h=ホストのみ c=コンテナ b=backend.env i=index-worker.env x=自動導出)\n'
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
