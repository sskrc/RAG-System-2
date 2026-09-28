# アーキテクチャ

システム全体の構成と、各コンポーネントの役割を説明します。

## コンポーネント一覧

| コンポーネント | 実装 | 役割 |
| --- | --- | --- |
| backend-rs | Rust ([apps/backend-rs/](../apps/backend-rs/)) | FUSE 仮想ファイルシステム + HTTP API + バックグラウンドワーカー群。システムの中核 |
| frontend-web | React 19 + TypeScript + Vite ([apps/frontend-web/](../apps/frontend-web/)) | Web UI (ファイルエクスプローラ・プレビュー・写真・AI チャット・ダッシュボード) |
| ai-worker | Python / FastAPI ([apps/ai-worker/](../apps/ai-worker/)) | OCR (Yomitoku)・顔検出/埋め込み (InsightFace)・画像埋め込み (CLIP) |
| rag_index_worker | Rust (backend-rs 内のバイナリ) | ファイルの内容抽出 → チャンク化 → ベクトル化 → Qdrant 登録 |
| native-stack | llama.cpp / whisper.cpp ([native-stack/](../native-stack/)) | BGE-M3 埋め込みサーバーと音声文字起こしのプレビルドバイナリ |
| サポートサービス | Docker Compose | Qdrant (ベクトル DB)、Collabora (Office 編集)、Authentik (認証)、SearXNG (Web 検索) |
| Caddy | リバースプロキシ | フロントエンド配信・API プロキシ。内部 API (`/api/v1/internal*` 等) への外部アクセスを遮断 |

## backend-rs の内部構成

backend-rs は 1 プロセスで次の役割を兼ねる Rust モノリスです。

### 1. FUSE 仮想ファイルシステム

`fuser` クレートで仮想ファイルシステム (`virtualfs`) をマウントします。実体は[ストレージバックエンド](backends.md) (ObjectStorage / FileSystem / GoogleDrive) の合成ツリーで、OS からは通常のファイルシステムとして見えます。

### 2. HTTP API (Axum)

デフォルトで `127.0.0.1:3000` で待ち受けます。主な API グループ:

| グループ | 内容 |
| --- | --- |
| files / upload | メタデータ取得、コンテンツ入出力、チャンクアップロード、サムネイル、アーカイブ閲覧、ACL、一括操作 |
| media-metadata | ffprobe / exiftool による詳細メタデータ、OCR 結果、文字起こし結果、メタデータ検索 |
| photos | 写真ルート・アセット・統合検索 (画像ベクトル・テキスト・字句索引の融合)・人物・顔クラスタ (統合/分割/割当)・類似グループ・SSE イベント |
| convert | ffmpeg 変換ジョブ (開始・状態・キャンセル・ダウンロード) |
| ai | AI チャット (SSE ストリーミング)、承認待ち操作の実行、AI ステータス、アップスケール、要約・文字起こし |
| editor collab | テキスト共同編集の WebSocket と保存 |
| shares / pages | 共有リンク (内部 + 公開 API)、Web 公開ページ |
| wopi | Collabora Online 連携 (WOPI プロトコル + `cool.html` プロキシ) |
| webdav | `/dav` — WebDAV アクセス (Basic 認証 → Authentik LDAP) |
| smb | SMB 資格情報の Samba 同期と有効化 API (`FS_SMB_ENABLED`、[sharing.md](sharing.md) 参照) |
| auth / config / system / tasks / logs | OIDC ログイン、システム設定、統計、タスクキュー、ログ (それぞれ SSE 対応) |

### 3. バックグラウンドワーカー

SQLite の耐久タスクキュー (`task_queue` テーブル、claim/lease/ack 方式) とファイルシステムイベントを起点に動作します。クラッシュや強制再起動でもタスクは失われず、リース期限切れで自動的に再配布されます。`rag_index_worker` は内部 HTTP API (claim/complete/fail/heartbeat) 経由でキューへアクセスするため、将来 AI 処理サーバーを分離できます。GPU を使うキューは同一の同時実行グループ (既定: `rag_index=gpu,photo_index=gpu`) に属し、グループの同時実行数 (既定: GPU 枚数) を超えて同時に動きません。

| ワーカー | 役割 |
| --- | --- |
| thumbnail_worker | WebP サムネイル生成 (image クレート、JXR は JxrDecApp、フォールバックで ImageMagick) |
| ffmpeg_worker | メディア変換ジョブ (同時実行 2) |
| image_upscale_worker | Real-ESRGAN によるアップスケール (x4plus / anime / animevideo) |
| media_metadata_event_worker | ffprobe (音声/動画) と exiftool (画像/RAW) によるメタデータ・EXIF 抽出 |
| photo_event / index / preview / similarity_worker | 写真インデックス (ai-worker で顔検出と画像ベクトル)、プレビュー生成、類似グループ化 |
| photo_search_index_worker | 写真検索の索引: 画像ベクトルを Qdrant の `photo_clip_v1` に公開し、字句索引 (FTS5 の `photo_search_fts`) を作り直す |
| rebuild_worker | ストレージプールのミラー再構築 |
| rag_index_worker | RAG インデックス ([ai-features.md](ai-features.md) 参照)。別プロセス (systemd サービス) として動作 |

### 4. ネイティブバイナリ管理

[apps/backend-rs/src/common/native_binaries.rs](../apps/backend-rs/src/common/native_binaries.rs) が `native-stack/` 配下のプレビルドバイナリを GPU に合わせて選択します。
`native-stack/` 自体は git 管理外で、GitHub Releases + Hugging Face から取得します ([native-stack-distribution.md](native-stack-distribution.md) 参照)。

- **whisper.cpp** (`whisper-cli`) — CUDA / ROCm / Vulkan / CPU 版。モデルは `ggml-large-v3-turbo`
- **llama.cpp** (`llama-server`, `llama-embedding`) — CUDA / Vulkan / OpenVINO / CPU 版。埋め込みモデルは BGE-M3 (Q8_0 GGUF)

ffmpeg / ffprobe / exiftool / ImageMagick / JxrDecApp / pdftotext / soffice / yt-dlp はシステムコマンドとして呼び出します。
yt-dlp だけは apt ではなく pip で専用 venv (`/var/lib/rag-system/yt-dlp-venv`) に入れ、`rag-ytdlp-update.timer` が毎日 `pip install -U yt-dlp` で更新します。

## リクエストの流れ

すべてのトラフィックは単一エントリポイント (開発時は Vite、本番は Caddy) を通ります。

```
ブラウザ → Caddy → backend-rs API → ストレージ抽象化 → 各バックエンド
                     ├→ ai-worker (OCR・顔認識)          [内部トークン認証]
                     ├→ Ollama または OpenAI 互換 API (チャット・ビジョン。llama-server / OpenAI / Gemini / Anthropic)
                     ├→ Collabora (Office 編集、WOPI コールバックは backend へ)
                     └→ Qdrant / SearXNG
```

内部 API (`/api/v1/internal*`, `/api/ai*`) は Caddy が外部アクセスを遮断し、サービス間は `X-Internal-Token` で認証します。トークンは 2 本に分かれていて、`FS_INTERNAL_API_TOKEN` (ワーカー用。`X-User-ID` を自由に選べる) は同一ホスト内にとどめ、分離 AI ノードには `FS_AI_INTERNAL_API_TOKEN` だけを配ります。後者はバックエンド側では `GET /api/v1/internal/ai/worker-config` にしか通らず uid も選べないので、AI ノードが侵害されても他ユーザーのファイルには届きません。

## 認証

- **Web UI**: Authentik への OIDC ログイン。セッションは暗号化された Cookie に保存し、管理者権限は OIDC のロールクレームから判定します
- **WebDAV**: Basic 認証を Authentik の LDAP アウトポストへの bind で検証します
- **SMB** (`FS_SMB_ENABLED=true` 時): NTLMv2 は事前共有ハッシュが必要なため、backend が WebDAV 認証成功時と設定ページの有効化ダイアログで `smbpasswd` により Samba (tdbsam) へ同期します。ユーザー名・パスワードは Web と同一です
- **POSIX マッピング**: SSSD が Authentik LDAP を参照し、FUSE / API が使う Linux UID/GID を Authentik ユーザーに対応付けます ([sssd-config/](../sssd-config/))
- **認証無効時** (`auth_enabled=false`): 全リクエストが固定 UID (デフォルト 1000) として扱われます

## Office (Collabora) 連携

Collabora は Docker で `127.0.0.1:9980` にプレーン HTTP で起動し、専用ポートは公開しません。

- ブラウザからの全トラフィックは単一エントリポイントを経由します
- `cool.html` のみ backend がプロキシし、WOPI URL の内部向け書き換え・CSP 調整を行います
- WOPI コールバックは backend の `/api/wopi/files/:uuid` が受け、JWT 的なトークン (`FS_WOPI_TOKEN_SECRET`) で検証します

## 起動時ベンチマーク

起動時に各コンポーネントの性能を自動計測し、ダッシュボードに表示します ([benchmarks/](../benchmarks/) のサンプルメディアを使用)。

- ストレージプールと FUSE マウントの I/O 性能 (シーケンシャル・ランダム・レイテンシ)
- AI モデルのレイテンシ: チャット LLM (Ollama か OpenAI 互換)、BGE-M3 埋め込み、whisper.cpp 文字起こし、Real-ESRGAN アップスケール、ai-worker の OCR・顔認識 (初回 + ウォーム 2 回目)

`GET /ai/status` では チャット LLM (`chat_backend`: Ollama か OpenAI 互換) / Qdrant / ai-worker / ネイティブバイナリの死活・レイテンシ・バージョンをライブ取得できます。
