# セットアップ

[async-setup.sh](../async-setup.sh) は、Ubuntu ホスト上の **LXD コンテナ**にスタック全体を自動構築するワンショットのセットアップスクリプトです。多くのフェーズは並列の非同期ジョブとして実行され、tmux のログダッシュボードで進捗を確認できます。

## 使い方

```bash
# 開発モード — 設定ファイルは rag-dev.toml (無ければ rag-dev.env)
./async-setup.sh --dev

# 本番モード — 設定ファイルは rag-deploy.toml (無ければ rag-deploy.env)
./async-setup.sh

# 設定ファイルを明示指定 (.toml / .env どちらでも可)
./async-setup.sh --dev my-config.toml

# 全設定の一覧と説明を表示
./async-setup.sh settings

# コメント付き TOML リファレンスを出力 (docs/settings-reference.toml と同内容)
./async-setup.sh settings --toml
```

## セットアップの流れ

### ホスト側

1. 設定ファイルの検証と、シークレットの自動生成・永続化 (Authentik 認証情報、内部 API トークン、WOPI シークレット、Qdrant API キーなど)
2. LXD コンテナの起動または再利用 (`RECREATE_CONTAINER` で再作成)
3. **GPU パススルー** — `lxc query /1.0/resources` で GPU を検出し、NVIDIA / AMD / Intel の CDI デバイスを自動設定 (`ENABLE_GPU=auto`)
4. データディレクトリのマウントと、アプリ・Authentik ポートの LXD proxy デバイス設定
5. コンテナへのペイロード転送とコンテナ内セットアップの実行
6. (開発モード) ホストのソースをマウントし、ビルドして開発サービスを起動

### コンテナ内

1. **bootstrap** — 基本パッケージ、タイムゾーン、NVIDIA CUDA toolkit、Docker、データディレクトリ
2. **workers** (並列) — サポートサービス起動、Authentik 設定、SSSD 設定、フロントエンドビルド、env ファイル生成、Caddyfile、systemd ユニット登録

## Docker サポートサービス

Compose プロジェクト `ragstack` (コンテナ内 `/opt/rag-system/deploy/support-services/docker-compose.yml`、セットアップ時に生成) として起動します。すべてループバックにのみバインドされます。

| サービス | ポート | 役割 |
| --- | --- | --- |
| qdrant | 127.0.0.1:6333 | RAG のベクトルデータベース |
| searxng-core (+valkey) | — | AI チャットの Web 検索 (MCP ツール `web_search`) |
| collabora | 127.0.0.1:9980 | Office 文書のブラウザ編集 (WOPI) |
| authentik-server / worker / postgresql | 9000 / 9443 | 認証 (OIDC + LDAP) |

## systemd サービス

| ユニット | 内容 |
| --- | --- |
| rag-llama-embedding.service | llama.cpp 埋め込みサーバー (BGE-M3)。`/v1/models` で readiness 判定 |
| rag-backend.service | Rust バックエンド (`fs` バイナリ)。FUSE のマウント/アンマウントも担当 |
| rag-index-worker.service | RAG インデックスワーカー |
| rag-ai-worker.service | Python AI ワーカー (venv + FastAPI) |
| rag-frontend-dev.service | Vite 開発サーバー (開発モードのみ。本番は Caddy が `dist/` を静的配信) |
| caddy | リバースプロキシ。内部 API への外部アクセスを遮断 |
| ollama.service | (任意、`INSTALL_OLLAMA=true`) チャット・ビジョンモデル |

## 認証の自動設定

- **Authentik** — API 経由で OIDC アプリケーション、LDAP プロバイダ/アウトポスト、管理者・ユーザーグループを自動作成します ([authentik-config/bootstrap.yaml](../authentik-config/bootstrap.yaml) がテンプレート)
- **SSSD** — Authentik の LDAP アウトポストを参照する NSS 専用ドメインを設定し、Authentik ユーザーを POSIX ユーザー (uid/gid 10000〜) にマッピングします ([sssd-config/sssd.conf](../sssd-config/sssd.conf))

## 設定ファイル (rag-dev.toml / rag-deploy.toml)

設定は TOML で書きます (従来の .env も引き続き使えます)。**書くのは変えたい値だけ**で、書かなければ全てデフォルトで動きます。テンプレートは [rag-deploy.toml.example](../rag-deploy.toml.example)。

- **キー名がそのまま設定名**。セクション (`[deploy]` 等) は整理用で意味を持ちません
- 未知のキーはエラーになり、近い名前を提案します (タイポ検出)
- `[env]` セクションだけは特別で、設定表に無い環境変数を自由に伝搬できます (例: `RAG_NATIVE_BACKEND = "vulkan"`)
- シークレット類は初回実行時に自動生成され、`<設定ファイル名>.secrets.env` に分離保存されます (.env 形式の場合は従来どおり同じファイルに追記)

全設定の定義は [async-setup.sh](../async-setup.sh) の `settings_table` に一元化されており (名前・書き込み先・デフォルト・説明)、`./async-setup.sh settings` で一覧できます。コミット済みのリファレンスは [docs/settings-reference.toml](settings-reference.toml)。

約 180 のキーがあり、大きく次のカテゴリに分かれます。

| カテゴリ | 主なキー |
| --- | --- |
| LXD / ホスト | `LXD_CONTAINER_NAME` `LXD_IMAGE` `PUBLIC_BIND_ADDRESS` `RAG_DATA_DIR` `APP_PUBLIC_URL` `ENABLE_GPU` 各サービスポート |
| Docker イメージ | `AUTHENTIK_*` `QDRANT_IMAGE` `COLLABORA_IMAGE` `SEARXNG_VERSION` など |
| シークレット (自動生成) | Authentik 初期認証情報、OIDC クライアント、LDAP bind、`FS_INTERNAL_API_TOKEN` `FS_WOPI_TOKEN_SECRET` `QDRANT_API_KEY` など |
| バックエンド (`FS_*`) | API ポート、マウントポイント、認証の有効/無効、機能フラグ (OCR・サムネイル・写真・共有・公開・変換・アップスケール) |
| 写真 / AI | `PHOTO_FACE_DETECTION_ENABLED` `PHOTO_AI_DEVICE_POLICY` `AI_OCR_DEVICE` `AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS` (動画フレーム取得間隔、既定60秒) `AI_INDEX_*` `AI_MCP_*` など |
| ネイティブスタック | `WHISPER_CPP_*` `LLAMA_CPP_*` `AI_EMBEDDING_NATIVE_*` (モデル、GPU レイヤー数、サーバーポートなど) |
| Ollama (任意) | `OLLAMA_VERSION` `OLLAMA_CHAT_MODEL` `OLLAMA_VISION_MODEL` など |

## GPU 対応

- **LXD** — NVIDIA / AMD / Intel GPU を検出して CDI デバイスとしてパススルー
- **ネイティブスタック** — llama.cpp / whisper.cpp は CUDA → HIP(ROCm) → Vulkan → CPU の順にフォールバック
- **ai-worker** — [install_worker_requirements.py](../apps/ai-worker/install_worker_requirements.py) が GPU の compute capability を確認して適切な torch wheel と ONNX Runtime バリアント (`onnxruntime-gpu` / `onnxruntime-openvino` / CPU 版) を選択
- **Real-ESRGAN** — プレビルドの `realesrgan-ncnn-vulkan` を使用 (Vulkan)
