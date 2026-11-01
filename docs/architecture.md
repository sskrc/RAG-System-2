# アーキテクチャ

中心は backend-rs という 1 つの Rust のプロセスで、ファイルシステム・HTTP API・バックグラウンドの仕事をまとめて持ちます。
GPU を使うモデル (OCR・顔・画像埋め込み・文字起こし・埋め込み・LLM) だけは、それぞれ別のプロセスに分けてあります。
別のプロセスにしてあるので、アンロードしてもメモリが減らないとき (Python の ai-worker、whisper-server) はプロセスごと終わらせて OS に返せます。埋め込み以外のモデルは、GPU のある別のマシンへ移すこともできます。

## コンポーネント一覧

| コンポーネント | 実装 | 役割 |
| --- | --- | --- |
| backend-rs | Rust ([apps/backend-rs/](../apps/backend-rs/)) | FUSE 仮想ファイルシステム + HTTP API + バックグラウンドワーカー群。システムの中核 |
| frontend-web | React 19 + TypeScript + Vite ([apps/frontend-web/](../apps/frontend-web/)) | Web UI (ファイルエクスプローラ・プレビュー・写真・AI チャット・ダッシュボード) |
| ai-worker | Python / FastAPI ([apps/ai-worker/](../apps/ai-worker/)) | OCR (Yomitoku)・顔検出/埋め込み (InsightFace)・画像埋め込み (既定は SigLIP 2)。`AI_WORKER_MODE` ごとに rag-yomitoku / rag-face / rag-clip の 3 つのサービスとして動く (一覧とポートは [deploy/ai-services.json](../deploy/ai-services.json)) |
| rag_index_worker | Rust (backend-rs 内のバイナリ) | ファイルの内容抽出 → チャンク化 → ベクトル化 → Qdrant 登録 |
| whisper_service | Rust (rag-core のバイナリ) | 文字起こしのサービス (rag-whisper)。whisper-server を子プロセスとして管理する |
| llama-native-launcher | Rust (rag-core のバイナリ) | 埋め込みサーバー (rag-llama-embedding) の起動役。GPU に合うプレビルドの `llama-server` を選んで既定ポート 6900 で動かす |
| native-stack | llama.cpp / whisper.cpp (git の外。[scripts/assets-dist.py](../scripts/assets-dist.py) がノードに要る束だけを GitHub Releases と Hugging Face から取り、コンテナの `/var/lib/rag-system/native-stack` に置く) | BGE-M3 埋め込みサーバーと音声文字起こしのプレビルドバイナリ |
| Ollama | ネイティブ (任意。`INSTALL_OLLAMA`、既定で入る) | チャット・ビジョンの LLM (`127.0.0.1:11434`)。OpenAI 互換 API の行に置き換えてもよい |
| mobile-app | Flutter ([apps/mobile-app/](../apps/mobile-app/)) | 写真同期アプリ (Android / iOS) |
| サポートサービス | Docker Compose | Qdrant (ベクトル DB)、Collabora (Office 編集)、Authentik (認証)、SearXNG (Web 検索) |
| Caddy | リバースプロキシ | フロントエンド配信・API プロキシ。ブラウザの `/api/fs/*` をそのままバックエンドに渡し、ワーカー用の `/api/v1/worker*` は 404 にし、内部トークンのヘッダは取り除く |

## backend-rs の内部構成

backend-rs は Cargo の workspace で、クレートは rag-core・fs・ai-router・ai-router-client・ai-harness です。

- rag-core ([apps/backend-rs/core/](../apps/backend-rs/core/)): バックエンドが無くても動くものと、バックエンドが土台にするもの。設定と環境・HTTP のクライアント・GPU の調停とインベントリ・変換器とその仲介・ネイティブのバイナリの選び方・文字起こし・Whisper サービス。バイナリは `whisper_service`・`rag_convert_run`・`llama-native-launcher` で、AI ノードはこのクレートの前の 2 つだけを組みます (バックエンドのクレートは組まない)。
- fs ([apps/backend-rs/src/](../apps/backend-rs/src/)): バックエンド。rag-core のモジュールを `common::*` として再エクスポートし、その上に下の役割を持ちます。ライブラリが外に出すのは、バイナリの入口 (`entry`) だけです (使われない `pub` の項目は、rustc の dead_code と CI の clippy が止めます)。
- ai-router ([apps/backend-rs/router/](../apps/backend-rs/router/)): AI の機能を RAG-System から分けるサーバー AI-Router。rag-core と ai-router-client だけに頼り、fs は使いません。バイナリは `ai_router`。いま動くものは [ai-router.md](ai-router.md) に書いてあります。
- ai-router-client ([apps/backend-rs/router/client/](../apps/backend-rs/router/client/)): AI-Router の API の型つきのクライアント。rag-core だけに頼ります。バックエンド (`services::ai_router`) が使い、AI-Router が答えの型 (`GET /v1/capabilities`) を共有します。呼び出しの形は [ai-router.md](ai-router.md#rag-system-からつなぐ-ai-router-client) にあります。

バックエンドは 1 プロセスで次の役割を兼ねる Rust モノリスです。

### 1. FUSE 仮想ファイルシステム

`fuser` クレートで仮想ファイルシステム (`virtualfs`) をマウントします。実体は[ストレージバックエンド](backends.md) (ObjectStorage / FileSystem / GoogleDrive) の合成ツリーで、OS からは通常のファイルシステムとして見えます。

### 2. HTTP API (Axum)

デフォルトで `127.0.0.1:3000` で待ち受けます。主な API グループ:

| グループ | 内容 |
| --- | --- |
| files / upload | メタデータ取得、コンテンツ入出力、チャンクアップロード、サムネイル、アーカイブ閲覧、ACL、一括操作 |
| media-metadata | ffprobe / exiftool による詳細メタデータ、OCR 結果、文字起こし結果、メタデータ検索 |
| photos | アセット・統合検索 (画像ベクトル・テキスト・字句インデックスの融合)・アルバム・人物と人物グループ・顔クラスタ (統合/分割/割当)・類似グループ・カメラ / 場所 / フォルダの絞り込み・インデックスの設定・SSE イベント |
| convert | ffmpeg 変換ジョブ (開始・状態・キャンセル・ダウンロード) |
| ai | AI チャット (SSE ストリーミング、セッション、添付)、確認待ち操作の実行、AI ステータス、画像の高解像度化、要約・文字起こし |
| arbiter | 調停役の内部 API: メディアの実行枠・GPU のグループ・グループのモデルの使用 (インデックスワーカーが使う) |
| editor collab | テキスト共同編集の WebSocket と保存 |
| shares / pages | 共有リンク (内部 + 公開 API)、Web 公開ページ |
| wopi | Collabora Online 連携 (WOPI プロトコル + `cool.html` プロキシ) |
| webdav | `/dav` — WebDAV アクセス (Basic 認証 → Authentik LDAP) |
| smb | SMB 資格情報の Samba 同期と有効化 API (`FS_SMB_ENABLED`、[sharing.md](sharing.md) 参照) |
| auth / config / system / tasks / logs | OIDC ログイン、システム設定、統計とサービスの死活、タスクキュー、ログ (system・tasks・logs は SSE 対応) |

失敗した要求には、どの API も同じ形で答えます: `{"error": <コード>, "message": <文>}`。`error` はクライアントが分岐し訳すためのコード (`not_found`・`turn_in_progress`・`setup_required` など、一覧は `api/error.rs` の `ErrorCode`)、`message` は人に見せるサーバーの文で、状態コードだけで足りるときは空です。ハンドラは `AppError` を返し、状態コードと文の組や、状態コードだけで答えることはテスト (`api_errors_are_app_errors`) が禁じます。WebDAV だけは、そのプロトコルの答え方をします。フロントは `lib/api/errors.ts`、モバイルは `api_client.dart` がこの形を読みます。

### 3. バックグラウンドワーカー

ワーカーは、ファイルシステムのイベントと、SQLite の耐久タスクキュー (`task_queue` テーブル、claim/lease/ack 方式) を起点に動きます。
タスクは、取り出したワーカーがリースを持っている間だけそのワーカーのものです。ワーカーが落ちたり強制再起動されたりしても、リースの期限が切れたタスクはキューに戻って配り直されるので、失われません。
`rag_index_worker` は別プロセスで、キューには内部 HTTP API (claim/complete/fail/heartbeat など) を通して触ります。

AI の機能は別のサーバー AI-Router が持ち、GPU のある別のノードに置けます (`RAG_NODE_ROLE=ai`、[setup.md](setup.md#ai-router-ai-の機能の窓口と-ai-専用ノード)、[ai-router.md](ai-router.md))。

GPU の取り合いと重いメディア処理の数は、バックエンドの調停役 (`common::arbiter`) が 1 つで決めます。

- GPU は、AI エンドポイントのグループ単位で貸します。エンドポイント表の行ごとに `group` (既定 `gpu1`、`openai` 行は `cloud`) があります。
  - モデルを載せる仕事 (インデックスの段のバッチ、高解像度化、チャットの文字起こしのツール) は、グループを 1 つずつ持ちます。待つ順は、チャット > 利用者のジョブ > インデックスです ([ai-features.md](ai-features.md#エンドポイントとグループ))。
  - NVENC の変換は、モデルの横で使う分として数えるだけで、待ちません。
  - チャットのターンはグループを「要求」します。要求があるあいだは新しく貸さず、持っているバッチは次の 1 件の区切りで止まって譲ります。
  - グループごとに「どのモデルが載っていて、いくつの使用が持っているか」の表も持ちます (`common::arbiter::models`)。載っているモデルはすぐ使え、使用のあるモデルは下ろさず、別のモデルはクラスの順で待ちます。常駐のモデル (埋め込み) は下ろしません。GPU のモデルを使う仕事 (インデックスのバッチ・チャットの LLM の呼び出し・画像の説明・字幕の翻訳・文字起こし・音声入力・読み上げ・生成・音楽・分離・吹き替え・高解像度化) は、どれも先にこの表で「使用」を取ります。自分でグループのモデルを下ろす処理はありません。下ろすのは、バックエンドが表に渡す `EndpointEvictor` だけです ([ai-router-2026-11-01.md](AI/plan/open/ai-router-2026-11-01.md) の §3)。モデルの大きさが分かるまでは、常駐でないモデルはグループに 1 つずつです。
- ffmpeg と ImageMagick の仕事は、メディアの実行枠を優先度の順に分け合います (下の ffmpeg_worker の行)。
- インデックスワーカー (別プロセス) は、この調停役を内部 HTTP API で使います。管理画面の処理キューに、グループの持ち主・チャットの要求・実行枠の混み具合が出ます。

仕事の配り方は、仕事の性質で次のように使い分けます。

| 仕事 | 仕組み | 例 |
| --- | --- | --- |
| 落ちても失われてはいけない、後でやる仕事 | SQLite の耐久キュー (`task_queue`、claim・lease・ack) | RAG のインデックス・削除・改名、写真のインデックス、そのモデルの段 |
| ファイルが変わったことへの後始末 | FsEvent の受け手 (ワーカーが自分の中継で受ける) | サムネイル、メタデータ、写真の検出、RAG のタスクを積む |
| 利用者が開始して待つ仕事 | ジョブの枠組み (`services::user_jobs`、`/api/fs/jobs` と変化のイベント) | 変換、高解像度化 |
| 足りない資源 (GPU・CPU の重い処理) | 調停役 (`common::arbiter`) | GPU のグループ、メディアの実行枠 |
| 取りこぼしの回収 | 定期の見回り・起動時の走査 | RAG・写真の reconcile |

| ワーカー | 役割 |
| --- | --- |
| thumbnail_worker | WebP サムネイル生成 (画像は image クレートか ImageMagick。ImageMagick には拡張子から決めた形式を明示して渡す。APNG・AVIF は ImageMagick で読めなければ ffmpeg。HEIC は heif-thumbnailer、JXR は JxrDecApp、SVG は rsvg-convert (標準入力から)、動画のポスターと音声のカバーアートは ffmpeg、実行ファイルは埋め込みアイコン) |
| ffmpeg_worker | メディア変換ジョブ。ffmpeg / ImageMagick の仕事はすべて 1 つの実行枠 (`FS_MEDIA_JOB_SLOTS`、既定は CPU 数の半分を 2〜8 に収めた数) を優先度の順 (変換 > サムネイル > プレビュー > インデックスの抽出) に分け合う。変換が持てるのは枠の半分 (1 つは残す) までで、1 人が実行中か待ちに持てるのは 8 件 (同時に走るのは 2 件)、全員で 64 件まで。超えると 429 を返す。ダウンロード用に抱えられる出力 (終わったジョブの出力と、動いているジョブが確保した分) は 1 人 `USER_JOB_DOWNLOADS_MAX_BYTES_PER_USER` (既定 10 GiB。0 で検査しない) までで、超えるジョブは始めずに 507 で断る。1 件には、動画・音声の長さに応じた期限 (30 分 + 長さの 20 倍、最長 1 日) があり、過ぎると ffmpeg を止める |
| image_upscale_worker | Real-ESRGAN による画像の高解像度化 (アップスケール。x4plus / anime / animevideo) |
| media_metadata_event_worker | 写真ライブラリの対象 (画像と動画) のメタデータ・EXIF 抽出 (動画は ffprobe、画像は exiftool) |
| photo_event / index / preview / similarity_worker | 写真インデックス (ai-worker で顔検出と画像ベクトル)、プレビュー生成、類似グループ化 |
| photo_search_index_worker | 写真検索のインデックス: 画像ベクトルを Qdrant の `photo_clip_v1` に登録し、字句インデックス (FTS5 の `photo_search_fts`) を作り直す。作り直す写真は、材料の表 (写真・名前とパス・場所とカメラ・キャプション・OCR と文字起こし・顔と人物・逆ジオ) のトリガーが `photo_search_dirty` に付けた印で決まり、印が 2 秒落ち着いてから 1 回だけ作り直す |
| rebuild_worker | ストレージプールのミラー: FUSE / SMB で書いたコピーを他のプールへ写す (イベントと定期の見回り) |
| rag_event_worker / rag_reconcile_worker | ファイルイベントから RAG のインデックス・削除・改名のタスクを積む / インデックスされていないファイルを 30 分ごとに最大 200 件積み直す |
| rag_index_worker | RAG インデックス ([ai-features.md](ai-features.md) 参照)。別プロセス (systemd サービス) として動作 |

### 4. ネイティブバイナリ管理

[apps/backend-rs/core/src/native_binaries.rs](../apps/backend-rs/core/src/native_binaries.rs) が native-stack (`RAG_NATIVE_STACK_ROOT`) のプレビルドバイナリを GPU に合わせて選択します。
native-stack は git 管理外で、ノードに要る束 (部品・機械・バックエンドごと) だけを GitHub Releases + Hugging Face から取得します ([native-stack-distribution.md](native-stack-distribution.md) 参照)。

- whisper.cpp (`whisper-server`、予備の `whisper-cli`) — CUDA / ROCm / Vulkan / CPU 版。モデルは `ggml-large-v3-turbo`
- llama.cpp (`llama-server`, `llama-embedding`) — CUDA / Vulkan / OpenVINO / CPU 版。埋め込みモデルは BGE-M3 (Q8_0 GGUF)

ffmpeg / ffprobe / exiftool / ImageMagick / rsvg-convert / JxrDecApp / heif-thumbnailer / 7z / pdftotext / soffice / yt-dlp / smbpasswd はシステムコマンドとして呼び出します。Real-ESRGAN (`realesrgan-ncnn-vulkan`) はセットアップが `/usr/local/lib/realesrgan-ncnn-vulkan` (root だけが書ける場所) に取得し、毎回 sha256 で照合します。
yt-dlp だけは apt ではなく pip で専用 venv (`/var/lib/rag-system/yt-dlp-venv`) に入れます。版は依存まで `deploy/yt-dlp/requirements.txt` (`deploy/yt-dlp/uv.lock` から書き出す) にハッシュ付きで固定し、上げるときはその一覧を作り直してセットアップを流します ([setup.md](setup.md#固定した版とハッシュの更新))。

## リクエストの流れ

すべてのトラフィックは単一エントリポイント (開発時は Vite、本番は Caddy) を通ります。

```
ブラウザ → Caddy → backend-rs API → ストレージ抽象化 → 各バックエンド
                     ├→ ai-worker・whisper (OCR・顔認識・文字起こしなど)  [行の API キー。同じ機械では鍵なし・ループバック]
                     ├→ Ollama・OpenAI 互換 API・Anthropic Messages API (チャット・ビジョン。llama-server / OpenAI / Gemini / Anthropic)
                     ├→ Collabora (Office 編集、WOPI コールバックは backend へ)
                     └→ Qdrant / SearXNG
```

バックエンドのルーターは呼び手の種類で分かれています。利用者の `/api/fs` (セッション、無認証なら運用者)、ワーカーの `/api/v1/worker` (内部トークン)、WebDAV の `/dav` (Basic)、公開の `/api/v1/public` などです。ワーカー用 (`/api/v1/worker*`) と AI サービス (`/api/ai*`) は Caddy が 404 にし、Caddy は `X-Internal-Token` を取り除きます。
ワーカーからバックエンドへの呼び出しは `X-Internal-Token` で認証します (AI サービスへの呼び出しは使いません。下の段落)。バックエンドは、プロキシを経由したリクエストや、ループバック・プライベートアドレス以外から来たトークンを受け付けません。

ワーカー用の `FS_INTERNAL_API_TOKEN` はバックエンドに管理者 (uid 0) として通るので、持っていれば全ユーザーのファイルを読み書きできます (uid をヘッダで選ぶことはできません。身元はバックエンドが要求の内側に持ちます)。これは同じホストの外に出しません。

AI サービスへの呼び出しは、OpenAI の API と同じ形です。受ける側 (AI-Router は、トークンごとの方針で。鍵を求めるエンジンは自分で) が鍵を確かめ、呼ぶ側はエンドポイント表の行ごとに鍵を書きます。行の鍵は、その行の URL にだけ `Authorization: Bearer` で送ります。空の行は鍵を送りません。
AI ノードの鍵で通るバックエンドのルートはありません。AI ノードが侵害されても、その鍵ではユーザーのファイルを読み書きできず、ほかの AI ノードも呼べません (鍵はノードごと)。
このリポジトリの AI サービス (ai-worker のモードと whisper) は鍵を確かめず、ループバックでだけ待ち受けます。別の機械からは AI-Router を通り (AI サービスの口は外に開きません)、同じ機械では繋げる利用者 (root・rag-index) を nftables が絞ります。サービスは要求の本文だけを読み、呼び出し元のファイルを直接読みません。1 つの AI ノードを複数の RAG-System で使えるのは、このためです。

同じノードの中でも、全権のトークンを持つのはバックエンド (root) と索引ワーカー (利用者 rag-index) だけです。
細工したファイルを解析する AI サービス・whisper・埋め込みサーバーは利用者 rag-ai で動き、env ファイルには鍵を入れません (埋め込みサーバーは自分の API キーだけ)。
これらは同じ利用者を分け合うので、ユニットが止まっている間に別のユニットがそのポートを先に取らないよう、ループバックの守りが各ポート (`deploy/ai-services.json` の `port` と埋め込みサーバーのポート) に「受ける socket が持ち主のユニットの cgroup にあること」を求めます (`owner-<名前>.nft`。ユニットが始まるたびに `ExecStartPre` で読み直す)。
索引ワーカーの利用者を分けるのは、同じ利用者のプロセスどうしでは環境変数 (`/proc/<pid>/environ`) を読めるからです。
rag-ai と rag-index のユニットには、データディレクトリが空に見えます (作業場所だけを結び付ける)。ストレージ・metadata.db・設定 DB は、HTTP を通さずには届きません。
バックエンドがアップロードされたファイルに対して起動する変換器 (ffmpeg・ImageMagick・exiftool など) は、`common/converter.rs` の 1 か所から、利用者 rag-convert・空の環境・バックエンドが開いた記述子の入力で起動します。変換器が細工したファイルで乗っ取られても、届くのは渡されたファイルと自分の作業場所だけです。

バックエンドの中のライブラリでアップロードされた中身を読むもののうち、C で書かれたもの (RAR の一覧と展開の libunrar・SQLite のプレビュー・zip の zstd など Rust でない圧縮の項目) と 7z の見出しの一覧は、`rag_parse` (`apps/backend-rs/src/bin/rag_parse.rs`、中身は `common/parse_run.rs`) が読みます。バックエンドは `common/parse_helper.rs` から、変換器と同じ形 (利用者 rag-convert・空の環境・記述子で渡す入力・標準出力の上限・時間の上限) でこれを起動し、答え (JSON か、項目のバイト列) だけを受け取ります。`rag_parse` が無い機械では、これらは読まれず、バックエンドの中で代わりに読むことはしません。
ユニットと env ファイルの対応は [setup.md](setup.md#サービスの利用者と-env-ファイル)。

このシステムは、利用者が置いたファイルをそのままブラウザで開きます。ファイルの中身にスクリプトが仕込まれていても (XSS) アプリのページでは動かないように、本番の構成ではアプリのページ (共有の `/share` も) に `Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'` を付け、このサーバーから配るスクリプトしか動かしません。
値は `deploy/content-security-policies.env` の `SPA_CONTENT_SECURITY_POLICY` の 1 か所で、Caddy (セットアップが Caddyfile を書くときに読む)・バックエンド・Vite のビルドがそこから読みます。開発モード (Vite の開発サーバー) では付けません。

この CSP と違う扱いをするページが 4 種類あります。

- 別のアプリのページ (v86・EmulatorJS・Scratch・Netron) には付けません。
- 読む人のスクリプトを動かすプレビュー (HTML の「スクリプトを実行」・TSX) は `/preview-frame.html` の中で動き、そこには別の CSP (常にサンドボックス) を付けます。
- チャットのシミュレーション (`create_simulation`、モデルが書いた HTML) は `/simulation-host.html` の中の `/simulation-frame.html` で動きます (2 ページはチャットのパッケージ `apps/chat-ui/assets/` のもので、`vite.config.ts` が束に入れます)。外へつながらない CSP (`default-src 'none'`) とサンドボックスに加え、枠を別のアドレスへ送れないよう、枠を持つホストのページに `frame-src 'self'` を付けます。「動かす」を押すまで動きません (docs/AI_Chat.md の `create_simulation`)。
- Mermaid の図は、アプリの window ではなく `/mermaid-frame.html` の中で組みます (`sandbox="allow-scripts"` の枠で、opaque origin)。図の本文はモデル・ツール・ファイルが書いたもので、mermaid は組む途中でノードの `img` を自分で取りに行くため、出来上がった SVG にかける画像の方針 (`withoutDisallowedSvgResources`) では間に合いません。この枠のページは meta の CSP (`default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data: blob:`) で、ネットワークの画像も接続も許さず、アプリへは SVG の文字列だけを postMessage で返します。枠の中の mermaid が取れる画像は `data:` と `blob:` だけなので、同じオリジンの画像 (`A@{ img: "/api/fs/files/<uuid>/content" }`) も図には使えません。その図は「The source image cannot be decoded」のエラー表示になります。図に画像を入れるときは `data:` の URL にします。図は 1 つずつ枠に渡し、30 秒の制限は枠がその図を受け取ったときから数えます。mermaid は `vite.config.ts` の `mermaidFramePlugin` が 1 本の IIFE (`/libs/mermaid-frame/mermaid-frame.js`) に束ねます (枠の中身は `apps/ui-kit/src/markdown/mermaidFrame/`、アプリの側の窓口は `mermaidFrameClient.ts`。どちらも共通の部品のパッケージ `apps/ui-kit` の持ち物で、枠のページと script を配るのは各アプリ)。
- STEP のビューアがメッシュ化に使う worker (`/assets/stepImport.worker-*`) にだけは、`'unsafe-eval'` を足した CSP を付けます。CAD カーネルの糊のコードが eval を使うためです。worker には worker のスクリプトと一緒に返した CSP が適用されるので、ページの側では eval は動きません。

## 認証

- Web UI: Authentik への OIDC ログイン。セッションは暗号化された Cookie に保存し、管理者権限は OIDC のロールクレーム (`FS_OIDC_ADMIN_ROLES`) から判定します。WebDAV / SMB / FUSE では NSS のグループ所属から判定します ([sharing.md](sharing.md#smb-ネットワーク共有))
- WebDAV: Basic 認証を Authentik の LDAP アウトポストへの bind で検証します
- SMB (`FS_SMB_ENABLED=true` 時): NTLMv2 は Samba の側にパスワードのハッシュが無いと検証できないため、backend が WebDAV 認証の成功時と設定ページの有効化ダイアログで `smbpasswd` を使って Samba (tdbsam) へ同期します。ユーザー名・パスワードは Web と同じです ([sharing.md](sharing.md#smb-ネットワーク共有))
- POSIX への対応付け: SSSD が Authentik LDAP を参照し、FUSE / API が使う Linux UID/GID を Authentik ユーザーに対応付けます ([setup.md](setup.md#認証の自動設定))
- 認証を無効にしたとき (`auth_enabled=false`): Caddy を通った要求 (`FS_PROXY_SECRET` の鍵 `X-Rag-Proxy` を持つもの) だけが、固定 UID (`FS_NO_AUTH_UID`、デフォルト 1000。0 は拒否) の管理者として扱われます。バックエンドの口へ直に来た要求は 403 です

## Office (Collabora) 連携

Collabora は Docker で `127.0.0.1:9980` にプレーン HTTP で起動し、専用ポートは公開しません。

- ブラウザからの全トラフィックは単一エントリポイントを経由します
- `cool.html` のみ backend がプロキシし、WOPI URL の内部向け書き換え・CSP 調整を行います
- WOPI コールバックは backend の `/api/wopi/files/:uuid` が受け、HS256 の JWT (`FS_WOPI_TOKEN_SECRET` で署名。未設定ならプロセスごとの乱数の鍵) で検証します
- 公開サイトの Caddy が coolwsd へ通すのはアプリが使う入口だけです (許可表 `CADDY_COLLABORA_ALLOWED`)。coolwsd の側でも、文書を直に受ける REST (`convert-to`・`get-thumbnail` など) の送信元 `net.post_allow` をループバックだけにしています (`collabora_extra_params`)。Caddy と docker を通った要求は docker のゲートウェイから来て、既定の許可 (192.168/16・172.16/12・10/8) に入ってしまうためです。アプリはこの REST を呼びません。`COLLABORA_IMAGE` を上げたら、`coolwsd.xml` の `net.post_allow` の件数を確かめます
- coolwsd の `net.lok_allow` (文書の中身がエンジンに出させる取得の宛先。リンク画像・外部セル参照・`WEBSERVICE`) は、イメージの既定だとプライベート範囲とループバックが入っていて、Collabora のコンテナから見た docker のゲートウェイ・LXD コンテナのほかのアドレス・LAN に届きます。`collabora_extra_params` が全部を何にも一致しない値 (`a^`) にして、取得先を WOPI ホストだけにします。`net.post_allow` の host も取得先に加わる属性 (`allow="true"`) なので `false` にします。実効値は coolwsd の起動ログの `Adding trusted LOK_ALLOW host` で読めます。あわせて Collabora の docker ネットワーク (`ragstack_office`。セットアップが作ります) の出口は、ループバックのガード (`static.nft` の `rag_office_guard` 表) が、新しい接続をアプリのポート (`FS_WOPI_CALLBACK_URL` のポート) だけ通します。docker の NAT の先 (LXD ブリッジ・LAN・外) へは出られません。WOPI ホストが別の機械なら、セットアップが引いた IPv4 アドレス 1 つを compose の `extra_hosts` に名前つきで入れ (docker の名前解決は、絞ったネットワークの側から外へ問い合わせるので使えません)、同じアドレスの同じポートだけ forward を通します。compose のあとに表を書くとき (`write_loopback_guard require`) にブリッジが引けなければ、表が `static.nft` から黙って消えないよう、セットアップを止めます

## 起動時ベンチマーク

起動時に各コンポーネントの性能を自動計測し、ダッシュボードに表示します ([benchmarks/](../benchmarks/) のサンプルメディアを使用)。

- ストレージプールの I/O 性能 (オンラインの各プールに 512 MB のファイルを書いて、シーケンシャル読み書き・ランダム読み取り・レイテンシ)
- マウント (FUSE) の速さは起動時には測りません。ダッシュボードのストレージプールの欄の「測る」で、管理者が測ります (`POST /api/fs/system/fuse-benchmark`)。結果は再起動しても残ります
- AI モデルのレイテンシ: LLM の行 (ホスト型 API の行は死活だけで測らない)、埋め込み、whisper サービスの文字起こし、Real-ESRGAN の高解像度化、ai-worker の OCR・顔認識・画像検索のクエリ埋め込み (埋め込み・OCR・顔・クエリ埋め込みは 1 回捨ててから測る)。どれも本番と同じクライアントと経路で測る (`benchmarks` モジュール)

サービスの死活は、バックエンドが 15 秒ごとに裏で調べます (`services::liveness`)。対象は Collabora・Qdrant・埋め込みのサーバーと、エンドポイント表の (サービス, URL) ごとで、モデルの表を保存するとすぐに 1 巡します。`GET /api/fs/system/services` (管理者) は、その結果 (状態・最後に調べた時刻・状態が変わった時刻・応答の時間・エラー・AI サービス自身の状態) を返すだけで、要求の中では調べません。

`GET /api/fs/ai/status` は、チャットのモデルの行 (行ごとに、そのサーバーが最後の巡回で答えたか `reachable`) を返します。管理者には、web 検索 (`web_search`: 有効か・SearXNG の URL)、埋め込みと文字起こしが使うバイナリ・デバイス・モデル (設定から解決したもので、実際には呼ばない)、ベンチマークの結果、MCP の状態も返します。ここでも何も調べないので、落ちているサービスがあっても待たされません。
