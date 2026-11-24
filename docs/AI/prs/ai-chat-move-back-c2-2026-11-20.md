# ai-chat を戻す 段 C2: ターンのエンジンを fs の中へ (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/done/ai-chat-move-back-2026-11-20.md) の判断 J1・J2・J4 と段 C2。**残りの 1〜4 は後の担当が済ませた (末尾の「残りの後」)。**

## 変えたこと

- ai-chat `9598738` の `server/src/turns/` と `files.rs`・`capabilities.rs`・`connections.rs` を `apps/backend-rs/src/ai_chat/turns/` に移した。ネットワークの境目のためだけのもの (アプリのトークン `aic_`・短いトークン・管理のトークンと管理 API・HTTP のルート `turns/api.rs`・`limits`) は移していない (J1)。
- 呼び手は fs の利用者そのもの (`turns/caller.rs` の `Caller`)。政策 (`Policy::app`) と AI-Router のトークンは設定から作る。ターンは `run::start` が `LiveTurn` を返し、出来事は `turns/engine.rs` の `TurnStream` (`TurnEvent {seq, kind, data}`) で読む。画面が読む出来事の形・`host_tool_call` でアプリの道具に頼む筋は今のまま。
- `ai_chat::turns::engine::{Engine, ChatLine}` が、これまで `services/chat_server` のクライアントがしていた呼び出し (ターンの開始・続き・決定・停止・道具の答え・ファイルの出し入れ・capabilities) をプロセスの中で受ける。`chat_turn.rs`・`chat_turn_files.rs`・`chat_line.rs`・`interrupted.rs` はその源だけを替えた。
- **消した**: `services/chat_server/` 一式、設定 `ai_chat_url`・`ai_chat_token`・`ai_chat_allow_plaintext` と `ServiceUrl`・`chat_token` の検査・`Invalid` の 2 つの値、`setup/` の AI_CHAT_* の検査・要約・表の行・constants.json の 3 値、`rag-deploy.toml.example` の節、`/system/services` の ai-chat の行 (liveness の巡回)、`AiBackendsReport.chat_server`、画面の `ChatServerPart` とその文言・試験。`auth.rs` の「ユーザーの短いトークンを失効する」呼び出し (トークンが無くなったので)。
- 画像の写しは ai-chat の別プロセス (`ai_chat_image`) でなく fs の `image_copy` (ImageMagick・変換用の利用者) で作る (`engine::FsPictures`)。

## 新しい表 (`metadata.sql`、1 回にまとめた)

`ai_chat_engine_cards`・`ai_chat_engine_files`・`ai_chat_engine_blobs`・`ai_chat_engine_files_held`。`ai_chat_engine_files` に `conversation_id` の列があり、いまの呼び出し (添付の受け渡し・ツールが作ったファイル) は会話 id を書く。**照合はまだ持ち主 (`chat/<uid>`) だけ**: 会話での照合と漏れ A〜E は C5。`secrets`・`session_tokens`・`tokens` の表は移していない (短いトークンの署名が要るだけだった)。

## 設定 (`settings!` に 31 行、設定の表・リファレンス・生成された型にも)

`ai_chat_code_sandbox`・`_http_request`・`_http_allow_hosts`・`_browser_cdp_url`・`_host_call_seconds`・`_parallel_reads`・`_parallel_subagents`・`_yt_dlp`・`_yt_dlp_program`・`_media_runs`・`_media_runs_per_user`・`_searxng_url`・`_web_search`・`_searxng_user_agent`・`_searxng_timeout_seconds`・`_mcp_servers` (秘密、JSON)・`_mcp_enabled`・`_mcp_idle_seconds`・`_mcp_timeout_seconds`・`_mcp_cache_seconds`・`_mcp_roots`・`_agent_max_steps`・`_subagent_max_steps`・`_sandbox_broker`・`_sandbox_timeout_seconds`・`_sandbox_memory_mb`・`_sandbox_concurrent`・`_sandbox_concurrent_per_user`・`_engine_files_total_mb`・`_engine_file_max_mb`・`_engine_files_ttl_seconds`。ターン数の上限は既存の `ai_chat_max_turns`・`_per_user`、カードの待ちは `AI_PENDING_OPERATION_TTL_SECS`、画像の直接入力は `AI_CHAT_DIRECT_IMAGE_*` を使う。エンジンは起動のときの設定で作る (MCP の接続を持つので、変えたら再起動)。

## 番人

- 新しく `turns/mod.rs` の `guards`: 古い道が戻らない・エンジンの外のチャットは AI-Router を利用者の名で聞く・プロバイダーは契約のもの・ターンは `ChatLine` 経由 (`services/chat_server` にあった 3 本を移し、設定を読む場所・クライアントを作る場所の 2 本は対象が消えたので廃した)。
- `core/src/http.rs` の一覧から `chat_server` の行を除いた。`api/error.rs` の例外はそのまま (`fake_chat_server.rs`)。
- 層・可変の static: 新しい子 (`ai_chat/turns`) は `static` を持たない (状態は `ServerState` の `OnceLock` の中)。env はエンジンから直接読まない (`deployment_env` と設定だけ)。

## 残り (次の担当へ)

1. **`chat_turn_tests.rs` と `fake_chat_server.rs` は木から消した (履歴にある)**。HTTP の偽サーバーに台本を流す作りで、サーバーが無くなったので動かない。台本で動くエンジンの偽物 (`ChatLine` の裏の trait) に書き直す。
2. `turns/tests/`・`turns/tests.rs` (ai-chat の HTTP 越しの試験 4,000 行) と `ts_tests.rs` は写していない。道具の試験は `media.rs`・`ports.rs` 等の中のものだけ。MCP の道具名の試験 1 本 (`McpHost::with_config` が要る) は外した。
3. 外部 API の接続 (`[[connections]]` の openai/anthropic) は持たない (接続は AI-Router の 1 つ)。`view_image` は fs の写しで出る。
4. `ai_chat_running_turns` の表と `interrupted.rs` は、再起動でターンが一緒に終わるので記録を外すだけにした。表そのものの整理は C5 以降。
5. ChatLine の `engine.capabilities` は 15 秒ごとの再計算 (`Engine::spawn_background`)。`/ai/status` の読み手はその写しを読む。
6. docs (`docs/setup.md`・`ai-features.md`・`AI_Chat.md`・`architecture.md`) の ai-chat の URL・トークンの記述は C12。`ai-chat-assets.manifest.json` と `vendor/ai-chat-crates` は C7。
7. AI-Router v0.6.0 (C8) は未対応 (v0.5.0 のまま)。

## 残りの後 (同じ日、次の担当)

1. **落ちていた試験 2 本を、番人を緩めずに直した。**
   - `the_setup_table_writes_the_defaults_of_the_settings`: `browser_wisp_ports` が `Vec<String>` で既定が非空だったため、セットアップの表の `80 443` と JSON (`["80","443"]`) が食い違った。設定を空白かカンマで区切る 1 本の文字列 (`"80 443"`) にし、`allowed_ports` が割る。
   - `api_errors_are_app_errors`: `api/ai_chat.rs` の 2 か所の `StatusCode::INTERNAL_SERVER_ERROR.into_response()` を `AppError::internal(..)` に。
2. **外部 API の接続を戻した (J1 のとおり全員が使える。トークンごとの方針は無い)。** 設定 `ai_chat_connections` (`AI_CHAT_CONNECTIONS`、秘密。JSON の配列):
   `[{"name": "cloud", "kind": "openai" か "anthropic", "url": "https://api.example.com/v1", "api_key": "...", "confirm_reads": false, "models": [{"id": "gpt", "model": "gpt-x", "label": "...", "context_length": ..., "images": true, "thinking": ..., "thinking_level": ..., "thinking_levels": [...]}]}]`。
   型と検査は `core/src/chat_connections.rs` (`parse`。`Settings::validate` がエラーにする。`router` の名前・重複・URL・空の models を断る)。ターンの側は `turns/connections.rs` の `Connections::from_config` (AI-Router の行の次に外部 API の行)。`Policy::app` が全部の名前を持つので、モデルの一覧 (`rows_for`・`capabilities`) に AI-Router の行と並ぶ。鍵は設定の中 (ai-chat の `api_key_file` は無い。秘密の行は画面と `/api/fs/config` に出ない)。死活は `Turns::round_externals` (15 秒ごとの能力の再計算のとき。探りと各モデルの能力。ai-chat の `liveness` の外部の巡回と同じ)。`setup/host/10-settings.sh` と `docs/settings-reference.toml` に行を足した。
3. **試験を戻した** (`chat_turn_tests.rs`、`scripted_line.rs`)。`ChatLine` は `Line` trait の上の薄い殻になり (`turns/engine.rs`)、本物は `EngineLine`。試験は台本で出来事を流す `ScriptedLine` を `ServerState::scripted` から差す。戻した試験 (8 本): 出来事の形と保存 (`a_turn_is_asked_of_the_engine_and_what_it_hands_back_is_kept`)・`host_tool_call` の往復と 2 度来ても 1 度だけ動く (`the_files_tools_answer_the_engines_host_tool_call`)・確認待ちのカードとクリックと決定が 2 度動かない (`a_card_of_the_files_runs_on_the_click_and_the_decision_does_not_run_it_again`)・断ったカード・`ask_user` の答えの検査・中断・つなぎ直し・ファイルの添付と道具の成果物の取り込み。ai-chat の HTTP 越しの試験 4,000 行は写していない (エンジンの中の試験は `turns/` の中)。
4. `browser_wisp` の試験は通った (別の担当のもの)。

5. 追加で落ちていた rag-core の試験 4 本のうち 2 本を直した (`settings.generated.ts` の生成し直し・`core/src/http.rs` の `AI_SERVICE_FILES` に `turns/upstream.rs`)。**残る 2 本は C6・C7 の分**: `ffmpeg::no_media_command_bypasses_the_input_guard` (`turns/media.rs` の ffmpeg 起動が `common::ffmpeg` を通らない。C6 で RAG-System の基盤に寄せる) と `setup_script::the_setup_runs_no_ai` (設定の表の行の説明に searxng・yt-dlp の語がある。C6・C7 で語の置き場を決める)。

ビルドが `MemoryMax=6G` を超えて OOM で落ちた (テストのビルドの codegen)。`CARGO_INCREMENTAL=0` で通る。
