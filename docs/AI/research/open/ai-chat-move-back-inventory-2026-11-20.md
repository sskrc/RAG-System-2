# ai-chat を RAG-System に戻すための棚卸し (2026-11-20)

調査だけ。直し方・順序・判断は書かない (方針は別の `plan/open/` に分ける)。調べた版: ai-chat `main` (HEAD `9598738`、v0.5.2、156 コミット)・RAG-System `main` (`271cd399`)・AI-Router `main` (`f5354c3`、Release は v0.5.0)。行数は `*.rs` / `*.ts(x)` / `*.py` / `*.css` の単純な `wc -l` (テスト・コメントを含む)。

## 1. ai-chat の木

### 1.1 Rust (`apps/backend-rs`、workspace 6 クレート)

workspace: edition 2021・`rust-version = 1.93`・`resolver = "2"`・version 0.5.2・clippy の `too_many_arguments` と `result_large_err` を allow (RAG-System と同じ 2 つ)・`[profile.release]` は `lto = "thin"` と `strip = "debuginfo"`。`Cargo.lock` は 305 パッケージ (RAG-System の `apps/backend-rs/Cargo.lock` は 437)。

| クレート (パッケージ名) | 行数 | 役割 | 外部依存 (Cargo.toml) |
| --- | --- | --- | --- |
| `base` (`ai-chat-base`、lib `ai_chat_base`) | 8,115 | AI-Router の `core` からの写し。HTTP クライアントと上限つき読み・egress proxy (`egress_proxy.rs` 992 行)・子プロセスの実行 (`process.rs`)・変換器 (`converter.rs` 2,059、`converter_sandbox.rs` 787)・ffmpeg の入力検査・言語・ログ設定・MCP の閉じ込め (`mcp_confine.rs` 1,142)・環境変数の読み口 (`env.rs` 80)・ソース走査 (`source_scan.rs`・`source_tokens.rs`)・`guards.rs` | libc, users, uuid, serde, serde_json, tokio(full), tokio-util, reqwest(rustls), url, tracing, tracing-subscriber。feature `test-support` で proc-macro2。dev: sha2, proc-macro2 |
| `harness` (`ai-harness`、lib `ai_harness`) | 25,327 | ターンのループと組み込みツール。`mcp.rs` 4,351・`host_tools.rs` 1,531・`llm_calls.rs` 1,397・`agent_step.rs` 1,345・`searxng.rs` 1,298・`guards.rs` 1,137・`browser.rs` 1,116・`testing.rs` 1,093・`approval.rs` 1,012・`http_request.rs` 909・`subagent.rs` 896・`followup.rs` 874・`prompt.rs` 785・`turn_loop.rs` 713 ほか (`run_code`・`code_sandbox`・`todo_tool`・`tool_index`・`ask_user`・`loop_guard`・`simulation`・`trace` など計 40 ファイル) | **path 依存**: ai-chat-base, ai-contract, ai-host-contract, ai-chat-sandbox-broker (`default-features = false`)、ai-router-client、llm-wire。外部: serde(rc), serde_json, async-trait, tokio, tokio-util, futures, tokio-stream, base64, uuid(v4,v5), regex, reqwest, url, tracing, chrono, parking_lot, sha2, sha1, hex, libc, users, ts-rs 12(optional `ts`)、**rust-mcp-sdk 0.10.0**(client, server, stdio, sse, streamable-http) |
| `host-contract` (`ai-host-contract`) | 4,063 | アプリがチャットを呼ぶ側の語彙: ターン API の本文・出来事・ツールの失敗・`tool_policy.rs` (604)・会話/ジョブ/ファイルの型・`ts` feature で `apps/chat-types` に TypeScript を書く | ai-contract(path), serde, serde_json, async-trait, regex, tracing, uuid, chrono, ts-rs(optional) |
| `sandbox-broker` (`ai-chat-sandbox-broker`、bin `ai_chat_sandbox_broker`) | 2,658 | `run_code` のコンテナを gVisor (`runsc`) で起こす root のブローカー。Unix ソケット・`SO_PEERCRED` で相手を確かめる。feature `broker` (既定) を外すと語彙とクライアントだけ | serde, serde_json, tokio(full), tracing。broker 側: libc, uuid, toml 1.1, tracing-subscriber |
| `server` (`ai-chat-server`、bin `ai_chat` と `ai_chat_image`) | 23,963 | チャットサーバー本体。`turns/` (ターンの駆動・ポート・動画・音声・3D・yt-dlp・画像のコピー・カード)・`config.rs` 1,161 (TOML)・`files.rs` 1,069・`admin.rs` 1,028・`tokens.rs` 756・`session_tokens.rs` 486・`policy.rs` 597・`liveness.rs` 550・`cli.rs` 415・`file_api.rs` 341・`db.rs` 280・`schema.sql` (tokens, secrets, session_tokens, cards, files, blobs, files_held)・`guards.rs` 626 | ai-harness, ai-host-contract, ai-contract, ai-router-client, llm-wire, ai-chat-base (すべて path)。外部: async-trait, serde, serde_json, **rusqlite 0.31 (bundled)**, parking_lot, **axum 0.7.5 (multipart)**, tokio, futures, tokio-util, sha2, hex, libc, subtle, hmac, rand 0.8, base64, chrono, url, reqwest(stream), tracing, **toml 1.1**, image 0.25 (png, jpeg, webp, tiff, gif, bmp)。dev: ts-rs, tower, tracing-subscriber |
| `client` (`ai-chat-client`、lib `ai_chat_client`) | 3,800 | アプリのサーバーがチャットサーバーを呼ぶ Rust クライアント (ターン・再接続・ホストツールの答え・短いトークン・ファイル) | ai-host-contract, ai-contract (path)、reqwest(rustls, stream, json, multipart), tokio, tokio-util, futures, bytes, serde, serde_json, url, parking_lot, rustls-pki-types。dev: axum, async-trait, tokio-rustls, rustls, hyper, hyper-util, tower |

crate の Release の資産 (`ai-chat-crates-v0.5.2.tar.gz`) に入るのは `client`・`host-contract` だけ (`vendor/ai-chat-crates/ai-chat/apps/backend-rs/` に `Cargo.lock`・`Cargo.toml`・`client`・`host-contract`)。`base`・`harness`・`sandbox-broker`・`server` は Release に入らない。

AI-Router の crate の使い方: `ai-contract` (`contract`)・`ai-router-client` (`router/client`)・`llm-wire` の 3 つを、`vendor/ai-router-crates/ai-router/apps/backend-rs/` への path 依存で読む (`ai-router-assets.manifest.json`、v0.5.0、`ai-router-crates-v0.5.0.tar.gz`、sha256 `c44250d3…`)。`harness/src/guards.rs` がこの 3 つだけに限る番人を持つ。

### 1.2 画面とパッケージ (`apps/`、pnpm workspace は `apps/*`)

| ディレクトリ | 行数 | 中身 |
| --- | --- | --- |
| `chat-ui` (`@sskrc/chat-ui` 0.5.2) | 42,441 (TS/TSX/CSS、`src/` 137 エントリ・テスト 109 ファイル) | チャットの画面一式。`AIChat.tsx`・`AIChatCore.tsx`・メッセージ・入力欄・承認カード・質問カード・ブラウザパネル・カメラ・楽譜 (`ScoreViewer`)・コンテキストゲージ・セッション一覧・Markdown (react-markdown 系)・`chatHost.ts`/`chatTransport.ts`/`chatSessionsApi.ts` (ホストとの口)・`locales/`・`register.ts`/`aiChatElement.tsx` (カスタム要素)・`testing/` (WithChatHost, fakeChatHost)・`assets/simulation-*.html/js`。ビルドは vite 7 (`vite.bundle.config.ts` で単体 ES モジュール + CSS の束も作る)。依存: abcjs 6.7.2, dompurify, framer-motion, highlight.js, katex, lucide-react, plantuml-encoder, react-markdown 10, rehype-katex/raw/sanitize, remark-cjk-friendly(+gfm-strikethrough), remark-directive/emoji/gfm/math, chat-types。peer: react 19.2, i18next 25.8, react-i18next 16.5 |
| `chat-types` (`@sskrc/chat-types` 0.5.2) | 1,311 | Rust の試験が書く `*.generated.ts` (admin, capabilities, chatApi, chatJobs, chatTools, hostTools, sessionTokens, turn) |
| `chat-sdk-ts` (`@sskrc/chat-sdk` 0.5.2) | 5,427 | アプリのサーバー用 SDK (ターンの中継・アプリのツール・`./mcp`・`./testing/fakeChatServer`) |
| `chat-sdk-py` | 6,164 (`src` と `tests`。uv.lock あり) | Python の SDK |
| `chat-admin` | 4,412 | チャットサーバーの管理画面 (vite+React) |
| `example-minimal-chat` | 1,288 | 組み込みの最小の例 (`@sskrc/chat-sdk` と `chat-ui` に workspace 依存) |
| `e2e-kit` | 227 | `chrome.mjs` 1 つ (package.json なし) |

### 1.3 `deploy/`・`setup/`・スクリプト

- `deploy/code-sandbox/` (Dockerfile 67 行・pyproject・requirements 108・uv.lock): `run_code` のコンテナの像 `ai-chat-code-sandbox:1`。
- `deploy/sandbox-broker/`: `ai-chat-sandbox-broker.service` (73 行)・`.socket` (26)・`sandbox-broker.toml` (35)。
- `deploy/yt-dlp/`: pyproject・requirements 86・uv.lock (yt-dlp の venv)。
- `ai-chat-setup.sh` + `setup/` (計 約 2,700 行): `lib/` (common, constants)・`host/` (10-settings, 20-config, 30-secrets, 40-lxd, 50-payload, 60-dev, 65-tokens, 70-summary, 80-commands)・`container/` (00-preamble, 10-packages, 20-tree-and-data, 40-builds, 50-users, 60-sandbox, 80-caddy, 85-loopback-guard, 92-ai-chat, 99-main)・`bundle-container.sh`・`constants.json`。設定は `ai-chat-deploy.toml` の `[deploy] [router] [tokens] [tools] [server]` (`AI_ROUTER_URL`・`AI_CHAT_APP_TOKENS`・`AI_CHAT_CODE_SANDBOX`・`AI_CHAT_SANDBOX_CONCURRENT`・`AI_CHAT_YT_DLP`・`AI_CHAT_MEDIA_RUNS`・`AI_CHAT_MEMORY_MAX`・`AI_CHAT_LOG`・`AI_CHAT_LOG_FORMAT`・`AI_CHAT_EXTRA_TOML` ほか)。秘密は設定の隣の `*.secrets.env` (AI-Router のトークン)。アプリのトークン (`aic_…`) は `ai_chat token create` が `chat.db` にハッシュだけ持つ。
- インストーラが作るもの (`setup/constants.json`・`50-users.sh`・`60-sandbox.sh`・`92-ai-chat.sh`): 変換用ユーザー `ai-chat-convert` (作業場所 `/var/lib/ai-chat-convert`、uid 束 3,100,000〜3,104,095、claim `/run/ai-chat/converter-uids`)・MCP 用の uid 束 3,110,000〜3,111,023 (`/var/lib/ai-chat-mcp`、claim `/run/ai-chat/mcp-uids`)・MCP の egress proxy (127.0.0.1:18411。ユニットの `HTTP_PROXY`/`HTTPS_PROXY`)・データ `/var/lib/ai-chat`・sandbox ブローカーのソケット `/run/ai-chat-sandbox-broker.sock`・グループ `ai-chat-sandbox-clients`・runs `/run/ai-chat-sandbox`・Docker + gVisor・Caddy の待ち受け 18410・nftables の loopback guard (`owner-server.nft`)・ユニット `ai-chat.service`・`ai-chat-sandbox-broker.socket/.service`・`ai-chat-loopback-guard.service`。`ai-chat.service` は `ReadWritePaths` を絞り、`MALLOC_ARENA_MAX=2`。
- `scripts/`: `assets-dist.py` (RAG-System の写し)・`check-code-doc-refs.py`・`check-doc-links.py`・`check-protocol.py`・`check-pack-crates.sh`・`check-shell.sh`・`hashed-locks.py`・`pack-crates.sh`・`pack-packages.sh`・`vendor-packages.py`・`setup/`・`tests/`。
- `docs/`: `chat-harness.md` (277)・`chat-protocol.md` (976)・`chat-ui-theming.md` (138)・`setup.md` (263)・`AI/` (prs 123 件)。
- ai-chat 側の pnpm: `packageManager` は RAG-System と同じ `pnpm@10.30.1+sha512…`。overrides は `tinyglobby>picomatch` 1 つ (RAG-System は 15 前後)。`pnpm-workspace.yaml` は両方 `apps/*`。

## 2. RAG-System 側の今のつなぎ

### 2.1 バックエンド

- `apps/backend-rs/Cargo.toml`: ai-chat から取る crate は `ai-host-contract` の 1 つだけ (`vendor/ai-chat-crates/ai-chat/apps/backend-rs/host-contract`)。AI-Router からは `ai-contract`・`ai-router-client` (同じ `vendor/ai-router-crates/…`)。ai-chat の `client` crate は vendor に入っているが依存していない (コメント: 「Release は Rust のクライアントを持たない」は古い。`vendor/ai-chat-crates/ai-chat/apps/backend-rs/client` はある)。
- `src/services/chat_server/` (1,806 行: `mod.rs` 558・`tokens.rs` 509・`turns.rs` 284・`client.rs` 227・`error.rs` 139・`files.rs` 89): チャットサーバーを呼ぶ RAG-System 自前のクライアント。`configured` が設定 `ai_chat_url` と `ai_chat_token` を読む唯一の場所。裏の巡回 (`services::liveness`) が `GET /v1/capabilities` を聞く。
- `src/ai_chat/` (37 ファイル・約 16,900 行。`api/ai_chat.rs` 791・`ai_chat_view.rs` 387・`ai_chat_preferences.rs` 100 を足すと 18,025): `chat_turn.rs` 886 (ターンの駆動と SSE の中継)・`chat_turn_tests.rs` 1,291・`fake_chat_server.rs` 518 (偽のチャットサーバー)・`fs_helpers.rs` 1,869・`fs_host.rs` 1,346 (ファイルのツールを、チャットサーバーが求めたとき動かす `FsHost`)・`persistence.rs` 1,163 (会話の保存)・`operations.rs` 966 (確認待ち)・`tools.rs` 879・`safety.rs` 676・`uploads.rs` 629・`edit_match.rs` 712・`grep_tool.rs` 471・`host_schema.rs` 378・`voice.rs` 300 ほか。`lib.rs` の `chat_files_of_the_server` が `FILES` で全ファイル名を列挙して番人にしている。
- 会話は RAG-System の `metadata.sql` が持つ: `ai_chat_sessions`・`ai_chat_messages` (+FTS 2 つ)・`ai_chat_attachments`・`ai_chat_pending_operations`・`ai_chat_running_turns`・`ai_chat_user_preferences`。ai-chat の `chat.db` (別の SQLite) は tokens・secrets・session_tokens・cards・files・blobs・files_held を持ち、会話は持たない。
- 設定 (`core/src/settings.rs`): `ai_chat_url` (`ServiceUrl`・`[Secret]`)・`ai_chat_token` (`[Secret]`・`aic_` 始まり 47〜256 文字)・`ai_chat_allow_plaintext`。検査は `Settings::validate()`。`core/src/tool_policy.rs` (219 行) が `ai_tool_policy` を持つ (`host-contract/src/tool_policy.rs` 604 行とは別物。先頭のコメントは「アプリ自前の方針・チャットサーバーの provider 名を [`CHAT_PROVIDERS`] に持つ」)。`FS_AI_CHAT_*`・`AI_CHAT_*` の env は `setup/host/10-settings.sh` の表にも出る (`AI_CHAT_URL`・`AI_CHAT_ALLOW_PLAINTEXT`・`AI_CHAT_TOKEN` の説明に「まだ読む所は無い」の古い一文が残っている)。
- `src/ai_chat/router_vision.rs`・`src/services/assignments.rs` は `capabilities.bundles` を読む (AI-Router `main` で消えた。4.2 参照)。

### 2.2 画面

- `apps/frontend-web/src/components/RagSystemChat/` (674 行): `RagSystemChat.tsx`・`useRagChatHost.ts`・`ragChatTransport.ts`・`OperationCardBody.tsx`・`RagFilePreview.tsx`・`RagBackLayer.tsx`・`ragCardKinds.ts`・`fileToolLabels.ts` ほか。`@sskrc/chat-ui` を import する場所は `i18n.ts`・`index.css`・`styles/chatTheme.css`・`RagSystemChat/*`・`UserJobsProvider.tsx`・試験数本。`vite.config.ts` が `@sskrc/chat-ui/assets/*` (simulation の frame など) を配信し、`optimizeDeps` に `@sskrc/chat-ui > abcjs` ほか 5 行を持つ。
- ルート `package.json` の `pnpm.overrides` が `@sskrc/chat-ui`・`chat-types`・`chat-sdk` を `file:vendor/ai-chat-packages/sskrc-*-0.5.2.tgz`、`@sskrc/ai-router-types` を `file:vendor/ai-router-packages/…-0.5.0.tgz` に固定。`frontend-web/package.json` は `@sskrc/chat-ui 0.5.2`・`chat-types 0.5.2`・`ai-router-types 0.5.0` に依存 (`chat-sdk` はルートの override にだけある)。
- `apps/frontend-web/src/components/Markdown/` (GrowiMarkdownPreview など) は RAG-System 自前で、chat-ui の Markdown とは別。両方とも react-markdown 10・remark/rehype・dompurify・highlight.js・katex・plantuml-encoder を使い、版の範囲は同じ。abcjs は chat-ui の依存 (6.7.2) で、RAG-System の `package.json` に直接は無い (lock にはある)。
- frontend-web と chat-ui の共通ライブラリの版範囲 (react 19.2・i18next 25.8・react-i18next 16.5・framer-motion 12.34・lucide-react 0.564・typescript ~5.9.3・eslint 9.39) は一致。vite・vitest は chat-ui が `^7.3.1`・`^5.0.3`。
- 作業ツリーに **追跡外の** `apps/chat-ui`・`apps/example-minimal-chat`・`apps/ai-router-admin`・`apps/ai-router-sdk-ts` がある (`git ls-files` は各 0。中身は `dist`・`node_modules`・`src` など)。`pnpm-workspace.yaml` が `apps/*` なので workspace の候補に入る位置にある。`apps/ui-kit`・`apps/e2e-kit` も同様に `apps/` にある。

### 2.3 資産とインストーラ

- `ai-chat-assets.manifest.json` (version 2、`sskrc/ai-chat` v0.5.2): bundle `ai-chat-crates-v0.5.2.tar.gz` (88,633 B、`vendor/ai-chat-crates`)、files `sskrc-chat-ui-0.5.2.tgz` (2,282,998 B)・`chat-types-0.5.2.tgz` (14,207)・`chat-sdk-0.5.2.tgz` (96,216)。`ai-router-assets.manifest.json`: v0.5.0。`vendor/ai-chat-packages/` に 0.1.0〜0.5.2 の tgz が全部残る。`vendor/ai-chat-crates.stale-root-2026-11-15/` も残る。
- `CLAUDE.md` の「いまは ai-chat `v0.5.0`」は、manifest (v0.5.2) より古い。
- `scripts/assets-dist.py` は RAG-System が正で、ai-chat と AI-Router が写しを持つ (冒頭コメント: 「ここの直しは向こうへも運ぶ」)。`.github/workflows/ci.yml` が 2 つの manifest を `ensure` し (`AI_CHAT_TOKEN` で ai-chat の非公開 Release を読む)、`setup/lib/assets.sh` が manifest を扱う。
- インストーラ (`async-setup.sh`・`setup/`): AI-Router と ai-chat の URL・トークンを設定として受けるだけ (`setup/host/10-settings.sh`・`20-config.sh` の `validate_chat_token`・`validate_service_url`・`70-summary.sh` の `print_ai_chat_summary`)。Docker・gVisor・sandbox ブローカーに触れるのは、既存の変換器ブローカー・Docker 周りの記述 (`10-packages.sh` ほか、Collabora など) だけ。`setup/constants.json` の uid・ポートに ai-chat の 3,100,000〜・3,110,000〜・18410・18411 は無い (RAG-System の変換 uid は `CONVERTER_UID_BASE = 3_000_000`・4,096 個、ポートは 18401・18402)。`setup/constants.json` の `AI_CHAT_TOKEN_PREFIX/MIN/MAX` は RAG-System 側の検査用。
- 文書: `docs/AI_Chat.md` (677 行。冒頭に「チャットサーバーが持つもの」「チャットサーバーで動くターン」の節)・`docs/ai-features.md` (196 行。「チャットサーバーへの接続」の節)。

## 3. 衝突・重なり (事実)

### 3.1 `ai-chat-base` と `rag-core` の重複

`diff` の差の行数 (`<`/`>` の合計)。同名ファイルでも中身は 5〜100% 違う。

| ファイル | base | rag-core | 差の行 | メモ |
| --- | --- | --- | --- | --- |
| `converter.rs` | 2,059 | 2,295 | 938 | 同じ系統の変換器 (uid 束・子の実行)。rag-core 側が uid 束 3,000,000 |
| `converter_sandbox.rs` | 787 | 915 | 412 | |
| `env.rs` | 80 | 343 | 349 | base は「ログ以外は env を読まない」。rag-core は env を 1 度読んで cache し、`env_*` 変種を持つ |
| `ffmpeg.rs` | 444 | 444 | 328 | 行数は同じ・中身は別 |
| `http.rs` | 466 | 1,298 | 1,138 | rag-core は `common::http::Clients` の元 |
| `language.rs` | 62 | 104 | 76 | |
| `logging.rs` | 85 | 172 | 187 | base は `AI_CHAT_LOG*`。rag-core は別の名前 |
| `process.rs` | 602 | 890 | 374 | |
| `scratch.rs` | 98 | 164 | 110 | |
| `setup_constants.rs` | 72 | 102 | 158 | |
| `source_scan.rs` | 240 | 279 | 163 | 番人の道具 |
| `util.rs` | 46 | 255 | 239 | |
| `egress_proxy.rs` | 992 | 無し | | MCP の egress proxy。rag-core には無い |
| `mcp_confine.rs` | 1,142 | 無し | | MCP の閉じ込め。rag-core の `converter.rs`・`lib.rs` のコメントに「MCP の uid」の言及だけ残る (`mutable_statics` の名簿に「MCP servers' one user」) |
| `source_tokens.rs` | 333 | 無し | | `guards` が使う Rust のトークン読み (`proc-macro2`) |

他の重なり: `host-contract/src/tool_policy.rs` (604) と `core/src/tool_policy.rs` (219)・ai-chat `client` (3,800) と RAG-System `services/chat_server/` (1,806)・ai-chat `server/src/files.rs`・`file_api`・`files_held`/`blobs` (チャットのファイルの保管) と RAG-System `ai_chat/uploads.rs`・`chat_files.rs`・`save_files.rs`・`attachments.rs`・`ai_chat_attachments` 表・ai-chat の `server/src/turns/pictures.rs`・`ai_chat_image` と RAG-System `ai_chat/image_copy.rs`・`router_vision.rs`・ai-chat の `harness/src/host_tools.rs` (ホストツールの口) と RAG-System の `FsHost`・ai-chat `turns/media.rs` (音声・動画・フレームの道具) と RAG-System の `chat_turn_files.rs`・`voice.rs`・ai-chat の `server/src/liveness.rs`・`capabilities.rs` と RAG-System `services::liveness`・`services/ai_router.rs`・ai-chat の `server/src/tokens.rs`・`session_tokens.rs`・`policy.rs`・`admin*.rs`・`cli.rs` (チャットのトークンと管理) と RAG-System の `ai_chat_token` 設定・`services/chat_server/tokens.rs` (短いトークン `aics_` の呼び側)。

### 3.2 RAG-System の番人 (`apps/backend-rs/src/lib.rs` ほか)

- `layering`: `LAYERS = common < stores < storage < fsops < services < search < workers < ai_chat < vfs < api < bootstrap < app`。`crate::<層>` の名指しが上向きなら落ちる。`every_module_is_in_a_layer` は `lib.rs` の `mod x;` 全部が表にあることを求める。`ai_chat` は `services` より上・`api` より下。
- `chat_files_of_the_server`: `src/ai_chat/` の全ファイルを `FILES` に列挙し、足したファイル・消したファイルで落ちる。コメント (lib.rs 87〜95 行) は今もチャットのループが「`ai-harness`、`harness/`」という別 crate だと書く。
- `mutable_statics`: `static` は名簿 `PROCESS_WIDE` にあるものと「一度だけ計算する値」の型以外を許さない。ai-chat のコードにある `static TURN_STOP`・`SandboxGate`/`GATE`・`EGRESS` (`OnceCell<Arc<EgressProxy>>`)・`SEARXNG_ENV_TEST_LOCK`・テストの `ONE_AT_A_TIME` が、この型の許可には当たらない形をしている (`OnceLock<FixedDeployment>` も)。
- `common/env.rs` 経由の env 読み (一つの env は一つのファイルだけが読む。`core/src/env.rs`・`settings!` の `env("…")`・`scripts/check-settings-registry.sh`・`settings-registry-allow.txt`): ai-chat は設定を TOML + DB で持ち、env は `AI_CHAT_LOG`/`AI_CHAT_LOG_FORMAT` (`base/src/logging.rs`)・`HTTP_PROXY`/`HTTPS_PROXY` (`mcp_confine.rs` の `proxy_variable`)・子の環境 (`environment_names`/`environment_matching`) だけを `base/src/env.rs` 経由で読む。ai-chat の `harness/src/deployment.rs` と `mcp.rs` は `std::env::temp_dir()`・`current_dir()` を呼ぶ (読むのはどちらも変数ではなく std の関数)。ai-chat は `main.rs` で `std::env::args()` を読む。
- ai-chat 側の番人 (戻した先で何を指すか決まっていないもの): `base/guards.rs` (env 読み・プログラム起動・クライアント作成・print・ffmpeg・AI-Router の基盤との同一性。AI-Router の `core` との「ずれの恐れがある写し」の指紋に `sha2` を使う)・`harness/guards.rs` 1,137 行 (ハーネスはバックエンドに依存しない=Cargo.toml を読む・アプリの語を出さない・AI-Router のキュー語 `arbiter`/`llm_slots`/`row_choice`/`gpu_group`/`ai_backends`/`llm_bundles`/`ai_service_client`/`config` を出さない・docker を直接触らない・外の変数名を出さない・生成する TypeScript の書き手は 1 つ)・`server/guards.rs` 626 (短いトークン・admin の道・画像デコーダ)・`host-contract/src/guards.rs`・`sandbox-broker/src/tests.rs`・`scripts/check-protocol.py`・`check-code-doc-refs.py`・`check-doc-links.py`。
- RAG-System の層の検査は `crate::<名>` の文字列を拾う。ai-chat の `harness`・`server` は別 crate として `ai_harness::`・`ai_chat_server::` で互いを呼ぶので、そのままでは `layering` の対象に入らない。
- RAG-System の `fs` クレートの SQLite は `Database::writer()` の 1 本の書き手と `begin_write(IMMEDIATE)`・`stores/schema/metadata.sql` 1 本 (形が違えば `SchemaMismatch`)。ai-chat の `server/src/db.rs` は自前の `rusqlite` 接続と `schema.sql` を持つ。
- RAG-System の AI ノードは `-p rag-core` だけでビルドする (`core/src/lib.rs`)。ai-chat の `base` は `rag-core` に載っておらず、`harness` は `rag-core` に依存しない。

### 3.3 版の差

- Rust: edition 2021・`rust-version = 1.93` は両方同じ。`Cargo.lock` の版は axum 0.7.9・tokio 1.52.3・reqwest 0.12.28・rusqlite 0.31.0・hyper 1.9.0・rustls 0.23.45・serde 1.0.228・serde_json 1.0.149・tokio-util 0.7.18・chrono 0.4.44・uuid 1.23.1・regex 1.12.3・image 0.25.10・ts-rs 12.0.1・tracing-subscriber 0.3.23・parking_lot 0.12.5・sha2 0.10.9・hmac 0.12.1・rand 0.8.6・url 2.5.8・users 0.11.0・libc 0.2.186・subtle 2.6.1・tower 0.5.3・proc-macro2 1.0.106 で両方一致。RAG-System の lock に無いもの: `rust-mcp-sdk` 0.10.0 (+ `rust-mcp-transport` 0.9.1・`rust-mcp-schema` 0.10.3)・`toml` 1.1.8 (RAG-System の `Cargo.toml` に `toml` 依存は無い)。base64 は ai-chat の直接依存が 0.22 (RAG-System の lock には 0.21.7 も 0.22 も出る)。RAG-System の `fs` が直接持ち ai-chat に無い: fuser, xattr, argon2, zip, tar, flate2, delharc, unrar, sevenz-rust2, lzma-rust2, icns, bzip2, cab, openidconnect, jsonwebtoken, ldap3, axum-extra, tower-http, walkdir, roxmltree, yrs (vendor/yrs パッチ)。axum の feature は RAG-System が `multipart`+`ws`、ai-chat が `multipart`。
- **ai-router-client の版は同一**。`vendor/ai-router-crates/` は ai-chat の木にあるものと RAG-System にあるものが `diff -rq` で差なし (どちらも AI-Router v0.5.0 の tarball、`router/client`・`contract`・`llm-wire`・`router`)。AI-Router `main` はこの後 `3d8cf62` (束を 1 つのモデルにする) で `bundles[]`・`prefer_row` を消しているが、Release は v0.5.0 のまま (`git tag` の最新は v0.5.0)。
- ts-rs: 両方 12.0.1。`ai-types` (`apps/ai-types`、RAG-System) は AI-Router の型を `settle_generated` で書く。chat-types は ai-chat の `host-contract`/`harness`/`server` の試験が `apps/chat-types` に書く。
- pnpm: `pnpm@10.30.1` で同じ。RAG-System の workspace は `apps/*` で frontend-web・mobile-app・ai-worker などを含む。chat-ui の `exports` は `src/*.ts(x)` を指す形 (パッケージとして `file:` tgz にして取り込んでいる今は `dist` 側の束と `src`)。chat-ui の `vite.bundle.config.ts` は `--configLoader runner`、`vitest` は ai-chat 側 5.0.3。

## 4. ai-chat の GitHub issue

`gh issue list -R sskrc/ai-chat --state all`: 1 件 (OPEN、2026-11-16)。

**#1 「AI-Router の束が 1 つのモデルになった: bundles[]・X-AI-Row・X-AI-Prefer-Row への追従」** (本文だけ・コメント無し。AI-Router `3d8cf62`、`docs/AI/prs/bundle-is-one-model-2026-11-16.md`)。issue が言う触る場所:

- `GET /v1/capabilities` の `bundles[]` が無い (束は `rows[]` の 1 行、`id` が束の名前・`kind: "llm"`)。`ai_router_client::capabilities::BundleInfo` と `Capabilities.bundles` が消える。ai-chat の `server/src/turns/upstream.rs` (243 行 `capabilities.bundles`) を `rows` 一本にする。`bundles` が出る場所を grep した結果: `harness/src/llm_calls.rs` 5・`harness/src/router_call.rs` 2・`server/src/turns/upstream.rs` 4・`ports.rs` 1・`server/src/turns/tests.rs` 7・`tests/compat.rs` 3・`tests/capabilities.rs` 1・`harness/src/guards.rs` 1 (これは `bundles`/`prefer_row`/`answered_row` を合わせた件数)。
- `X-AI-Prefer-Row` が廃止され、チャットの応答に `X-AI-Row` が付かない (`Extensions::prefer_row`・`PREFER_ROW` が消え、`answered_row`・`ROW` は残るが常に `None`)。`harness/src/router_call.rs` の `prefer`・ターンの「答えた行」の記録・カード・`turns/run.rs` 321 行の扱いを外す。会話を同じ行に続けるのは AI-Router が覚える (再起動・1024 件超で忘れる)。
- `GET /v1/models` から `kind` が消え、束の中の行は一覧に出ず名前で呼べない (`404 model_not_found`)。`model` に束の中の行の id を保存している割り当て・接続の設定は、束の名前に直す。
- 窓の `row` は呼び手が書いた名前 (束の名前) を返す。試験の偽サーバー (`turns/tests*.rs`・`harness/src/testing.rs`) の `x-ai-row`・`x-ai-prefer-row` も直す。

RAG-System 側にも同じ読みがある: `ai_chat/router_vision.rs` (28・43 行)・`services/assignments.rs` (108 行) が `capabilities.bundles` を使う (v0.5.0 の crate では存在し、AI-Router `main` の crate では存在しない)。

## 5. 未完の段

### 5.1 ai-chat `docs/AI/plan/open/` (6 件) と `research/open/` (1 件)

| 文書 | 残り (1 行ずつ) |
| --- | --- |
| `chat-harness-doc-check-2026-11-15.md` | HD-1: `docs/chat-harness.md` の既定値・上限・振る舞いを `harness`・`server` のコードと節ごとに突き合わせる ☐。HD-2: 食い違いを文書に反映し `check-doc-links.py`・`check-code-doc-refs.py` を通す ☐ |
| `chat-ui-leftovers-2026-11-15.md` | UL-1 iOS 実機・UL-2 Firefox/Safari・UL-3 `ai-chat-dev` の実画面と RAG-System の `vite build`・UL-4 `examples/baseline/` の全プロパティの比べ・UL-5 `check:example` (実ブラウザ)・UL-6 `hashed-locks.py check` (`uv` が古い)・UL-7 `shellcheck` が無い・UL-8 Python SDK の `pytest`/`mypy`・UL-9 見た目の細かい比較。全部 ☐。利用者の作業: GitHub の秘密 `UI_KIT_ASSETS_TOKEN` を消す |
| `generated-files-model-result-remaining-2026-11-16.md` | G0 失敗した会話の `tool_trace` と `messages` を取り見立てを追記・G7 RAG-System と chat-ui が `/v1/turns` の `messages` に前のターンの `role: tool` を送っているかの確認・G8 本文の `chat:<id>` を添付 URL に置き換える (G0 次第で「行わない」)。D5 は G0 の結果で決め直す。全部 ☐ |
| `new-backends-leftovers-2026-11-15.md` | NB-1 動画の待ちの間 `places` を持ち続け他の会話が待たされる・NB-2 `chat-sdk-ts` の `reconnect` が約 8 秒で諦める・NB-3 `speak` の声の探し方 (`tts.voices` を読まない)・NB-4 `speak` の `text` 上限 1,000 字と AI-Router の 4,096 字・NB-5 3D のビューア (chat-ui)・NB-6 `ChatMedia::job` に保存前の検査の口・NB-7 `create_job` 応答待ちの停止で AI-Router のジョブが残る窓 (NB-1 と一緒)・NB-8 `generate_3d` の `mc_resolution` 上限 320 固定。全部 ☐。実エンジン (VOICEVOX・COEIROINK・TripoSR・HyperFlow) の確認は利用者の指示で計画から削除済み・未確認 |
| `security-recheck-ai-chat-view-2026-11-15.md` | V1 (AI-Router の方針が正本) の ai-chat 側の観点の置き場: VC-1 MCP の閉じ込め (HTTP/SSE の MCP は root のチャットサーバーが `reqwest::Client::new()` で呼ぶ)・VC-2 `ai-chat-client` の上限・VC-3 確認のカードの経路・VC-4 承認なしに GPU を動かせないこと ほか。**自動では実行しない** (利用者の指示) |
| `yue2-music-backends-2026-10-29.md` | RAG-System の同名 plan の写しの写し。残りは B0 (別の PC の単体の層・Turbo 立ち上げ。利用者の作業)・B11 (本物のエンジン)。ai-chat 側で直すものは無い |
| `research/open/generated-files-model-result-2026-11-16.md` | 調査。G1〜G6・G9 は済 (prs にある) で、残りは上の `-remaining` に分けた |

### 5.2 AI-Router `docs/AI/plan/open/chat-product-split-remaining-2026-11-15.md` (16 行、進捗表は V1 の 1 行だけ)

V1: 両プロダクトのセキュリティの見直しを回し直す (読む子が調べ `research/open/` に書き、直しは別の子)。含むもの: AI-Router の関門-4 の再実行 (`ai-router-security-fixes-remaining-2026-11-02.md`)・C2b/C3 の注記・A3・B1・K2・C4・C5・C6 の注記 (MCP の結果が `confirm_reads` の行でも読み取りのカードにならない扱い・yt-dlp の「常に許可」の鍵 ほか)。**利用者の指示で自動では実行しない。**

同じディレクトリにあるチャット関連の open: `ai-chat-split-prompts-2026-11-07.md`・`yue2-music-backends-remaining-2026-11-15.md`・`ai-router-remaining-2026-11-15.md`・`ai-router-rag-remnants-remaining-2026-11-15.md`・`ai-router-release-v0-6-0-2026-11-15.md`・`admin-redesign-benchmark-multimodel-2026-11-16.md` (中身は読んでいない)。

### 5.3 RAG-System 側の関連 open

`docs/AI/plan/open/`: `chat-ask-user-remaining-2026-10-29.md`・`chat-features-remaining-2026-10-24.md`。`research/open/`: `ai-chat-dev-s4-findings-remaining-2026-11-14.md` (中身は読んでいない)。

## 6. 読んでいないもの

ai-chat の各クレートの個々の関数・`docs/chat-harness.md`・`docs/setup.md`・`setup/` の各シェルの全文、`harness/src/guards.rs` が禁じる語の全部、ai-chat `prs/` 123 件、AI-Router の Release v0.6.0 準備の文書、chat-ui の個々の部品と RAG-System `RagSystemChat` の呼び方の詳細。行数と依存は `wc -l`・Cargo.toml・package.json・`Cargo.lock` から取った。ビルドもテストも流していない。
