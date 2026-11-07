# RAG-System のインストーラから AI を全部外した (2026-11-07)

利用者の方針 (2026-11-07): **RAG-System は AI らしい動作を一切しない。** GPU の判別・native-stack の AI の束・Ollama・埋め込みサーバー・Whisper・AI ワーカーの venv・SearXNG・yt-dlp・run_code の像・AI-Router は、RAG-System のコンテナに要らない。AI-Router は別のコンテナ (AI-Router のリポジトリ [sskrc/ai-router](https://github.com/sskrc/ai-router) のインストーラ) が作る。1 台に両方を入れる道は作らず、移行のコードも書かない。方針の全体は [ai-router-switch-2026-11-02.md](../plan/done/ai-router-switch-2026-11-02.md)。

この文書は、その**インストーラ側** (`async-setup.sh`・`setup/`・`scripts/`・`deploy/`・設定の表・文書) の変更を記録する。rag-core の Rust の側は [ai-pruned-from-rag-core-2026-11-07.md](ai-pruned-from-rag-core-2026-11-07.md)。AI-Router 側が読む元は、分ける前の固定のコミット `e7b09490`。

## 入力の取り決め (これだけを受ける)

| 設定 | 書き込み先 | 意味 |
| --- | --- | --- |
| `AI_ROUTER_URL` | backend.env | AI-Router の URL。空なら AI の機能なし (既定) |
| `AI_ROUTER_TOKEN` | backend.env (秘密) | RAG-System のトークン (`rag-system`)。AI-Router 側が作る |
| `AI_ROUTER_WORKER_TOKEN` | backend.env (秘密) | 索引のワーカーのトークン (`rag-index`)。ワーカーはバックエンドの設定から読む |
| `AI_ROUTER_ALLOW_PLAINTEXT` | backend.env | ほかの機械の平文の `http://` を許すか |

ほかに AI のために残る設定は、RAG-System が AI-Router に**何を頼むか**の設定 (`AI_ASSIGNMENTS`・`AI_TOOL_POLICY`・`AI_INDEX_*`・`AI_CHAT_*` など、Rust の `Settings` かコードが読むもの) だけ。AI-Router を入れる・開く・動かす設定 (`INSTALL_AI_ROUTER`・`AI_ROUTER_PUBLIC`・`AI_ROUTER_PORT`・`AI_ROUTER_LISTEN_PORT`・`AI_ROUTER_DATA_DIR`・`AI_ROUTER_EXTRA_TOML` ほか) は表から消した (書くと「未知の設定」で止まる)。

## 消したもの

| 区分 | 消したもの |
| --- | --- |
| ホストの手順 | `probe_container_gpus` (`gpu_probe.py` を流して `/etc/rag-system/gpu.json` を書く段)・`ensure_native_stack_assets`・`native_selection`・`make_first_ai_router_tokens` (`setup/host/65-ai-router.sh`)・AI-Router のプロキシ口 (`rag_ai_router`)・AI ノードの要約 |
| コンテナの手順 | `setup/container/92-ai-router.sh` (ユニット・設定・nftables の owner 表・最初の表)・Ollama・Real-ESRGAN・yt-dlp の venv・AI ワーカーの venv とモデル (`fetch_models`)・uv と `managed_python` (使うのは AI の Python だけだった)・run_code の像・SearXNG と Valkey (compose と設定)・AI ワーカーと Whisper と埋め込みサーバーの env ファイルとユニット・MCP の利用者・`rag-ai` の利用者・Caddy の AI-Router のサイト・ループバックの守りの AI の表 (Ollama・Whisper・AI のポート・owner 表) |
| 共有の部品 | `setup/lib/ai-services.sh` (AI サービスの一覧の読み・ポート・ユニット・最初の表・トークンの方針)。ユニットの一覧 `app_units` だけを `setup/lib/units.sh` に残した |
| 設定 | `RAG_NODE_ROLE` (AI ノードの役割ごと)・`INSTALL_AI_*`・`INSTALL_OLLAMA`・`INSTALL_CODE_SANDBOX`・`AI_ROUTER_*` の運転の設定・`AI_WORKER_*`・`RAG_NATIVE_*`・`WHISPER_CPP_*`・`LLAMA_CPP_*`・`AI_EMBEDDING_NATIVE_*`・`AI_IMAGE_UPSCALE_*`・`AI_OLLAMA_*`・`OLLAMA_*`・`SEARXNG_*`・`OPENAI_API_KEY`・`ANTHROPIC_API_KEY`・`PHOTO_AI_DEVICE_POLICY` ほか画像埋め込み・顔検出の worker の設定・`AI_CHAT_GPU_PRIORITY*` (Rust が読まなくなった)。`role_secret_names` (ロールごとの秘密の絞り) |
| 定数 | `setup/constants.json` の `RAG_MCP_USER`・`RAG_MCP_HOME`・`CADDY_PROXY_PORT_AI`・`RAG_GPU_FILE` |
| スクリプト | `scripts/setup/gpu_probe.py`・`extract_realesrgan.py`・`scripts/hashed-locks.py` (RAG-System に Python のプロジェクトは無くなった)・`scripts/tests/test_gpu_probe.py`・`test_worker_rows_copy.py`・`audit-deps.sh` の Python の枝 |
| 資産 | `native-stack.manifest.json` (llama.cpp・whisper.cpp・モデルの束)・`deploy/code-sandbox/`・`deploy/yt-dlp/`・`deploy/support-services/` |
| 文書 | `docs/ai-service-protocols.md`・`docs/ai-service-lifecycle.json`。`docs/native-stack-distribution.md` は web-assets だけの [assets-distribution.md](../../assets-distribution.md) に書き直した。`docs/setup.md` は AI の節を「AI-Router につなぐ」に置き換え、AI のユニット・利用者・GPU・固定した版の行を消した |

**残したもの (AI ではない)**: GPU のパススルー (`ENABLE_GPU`・`gpu_attach_plan.py`) は動画の変換 (NVENC・VAAPI) のため。どの GPU があるかを調べる仕組みは**残さない**: バックエンドの `hwaccel.rs` が ffmpeg を実際に動かして確かめる (`RAG_FFMPEG_HWACCEL`)。`/etc/rag-system/gpu.json` を読む Rust は無くなった ([ai-pruned-from-rag-core-2026-11-07.md](ai-pruned-from-rag-core-2026-11-07.md))。

`deploy/ai-services.json` は**まだ消していない**: `apps/backend-rs/contract/` (`ai-contract`) が `include_str!` で読む。Release `v0.2.0` の path 依存に切り替えて `contract/` を消すとき (5b-1) に一緒に消す。

## 入れ物の変更 (コンテナの中身)

- 利用者は `rag-index` と変換用の `rag-convert` だけ (`rag-ai`・`rag-mcp`・`ollama` は作らない)。変換の仲介のソケットのグループ `rag-convert-clients` は `rag-index` だけ。
- ユニットは `rag-backend`・`rag-index-worker`・`rag-convert.socket`/`rag-convert@`・`rag-loopback-guard`・Caddy の drop-in と、dev の `rag-frontend-dev` だけ。
- ループバックの守りに残るのは、変換用の uid が外へ出ない規則・Authentik の口・Caddy の LXD proxy 用の口 (18401・18402)・無認証になれる構成の入口と出口・Collabora の表。`rag_guard_ollama`・`rag_guard_whisper`・owner 表は無い。
- 隠す場所 (`storage-hide.conf`) の対象は `rag-index-worker` と `rag-convert@` だけ。関数の名前を `parser_unit_*` に替えた (`ai_unit_*` は「AI のユニット」の意味だった)。
- `apt` の入れるものから Vulkan・espeak・OpenGL を外した (AI の側だけが使った)。
- 取り込む資産は、リポジトリ直下の `*.manifest.json` 全部 (`setup/lib/assets.sh` の `asset_manifests`): `web-assets.manifest.json` (フロントエンドのランタイム。`INSTALL_FRONTEND=false` では取らない) と `ai-router-assets.manifest.json` (AI-Router の Release `v0.2.0` の crate の束と画面のパッケージの tarball。`vendor/` に展開され、cargo と pnpm が読む)。**取るのはホストだけ** (`gh`・`GITHUB_TOKEN` がある側。`ensure_web_assets` が取って dev の木へ展開し、`push_assets` が本番ではコンテナのキャッシュへ送る)。コンテナの `unpack_assets` はキャッシュから木へ展開するだけで、トークンも非公開リポジトリへの道も持たない。コンテナのフロントエンドのビルドの内容ハッシュには `*.manifest.json` を入れた (資産の版が変わればビルドし直す)。dev の `ReadWritePaths=` からは、消えたアプリの `node_modules` を外した。

## 確かめたこと

| 確かめ | 結果 |
| --- | --- |
| `scripts/check-shell.sh` (shellcheck 0.11.0。async-setup.sh と束ねたインストーラ) | 通った |
| `./async-setup.sh render <dir> --dev` と、`rag-deploy.toml.example` を写した本番の形での render | 通った。書き出したファイルは Caddyfile・backend.env・index-worker.env・compose・sssd.conf・smb.conf (dev)・policy.xml・ユニット 7 つ・守りの表 1 つ・tmpfiles だけで、AI のユニット・env・表は無い |
| `cargo test -p rag-core --lib` (`setup_script`・`convert_broker`・`setup_constants` を含む) | 280 件通った。`setup_script.rs` は、消したものの試験 (Ollama・AI の守り・AI-Router のサイト・AI ワーカーの確かめ) を消し、`the_setup_runs_no_ai` (インストーラに AI の語が無い・書き出すユニットの一覧・backend.env に AI-Router の 4 つの設定・Caddy のサイトは 2 つ) を足した |
| `scripts/check-settings-registry.sh` | (a)(b)(b2)(c)(e)(f) 全部 OK |
| `scripts/tests/test_assets_dist.py` | 通った |
| `scripts/check-collabora-gate.sh` | 通った |
| `python3 scripts/check-doc-links.py` | この文書と `docs/setup.md`・`README.md`・`assets-distribution.md` に壊れたリンクは無い |

**未** (本物のコンテナで確かめていない): `./async-setup.sh --dev` で `rag-system-dev` を作り直す道。これはこの後の段 (計画の 3) で行う。
