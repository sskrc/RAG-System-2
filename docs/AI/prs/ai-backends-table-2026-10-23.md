# AI バックエンドの表・用途の割り当て・行の状態 (段 W1、2026-10-23)

方針: [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の W と段 W1。
現状の調査: [ai-media-services-and-settings-2026-10-23.md](../research/open/ai-media-services-and-settings-2026-10-23.md) の 1・3。

設定画面そのもの (W2) は W0 の案 (`ai-backends-settings-ui-2026-10-23.md`、試作のブランチ) のあとに作る。この段はバックエンドと、今のフォームが壊れない追従だけ。形は W0 の試作の「API の形」に寄せた (全部の行に `id`・系統の表は生成物・`ai_assignments`・ルート `config/ai-backends`)。

## 入ったもの

| 何を変えたか | どこ |
| --- | --- |
| サービスごとの表 `ServiceTraits` (`traits`・`all_traits`): 行が持つ項目 (`RowField`)・鍵を取るか・モデルを pull するか・下ろせるか・既定で測るか・受けられる用途 (`Purpose`)・空のときのグループ・URL とモデルの例。LLM の系統の違いは `LlmProvider::row_fields`・`pulls_models`・`unloads`・`url_example`・`model_example` (llm.rs の中だけ)。表は静的なので、要求でなく `settings.generated.ts` の定数 `AI_SERVICE_TRAITS` として画面に渡す (セットアップの画面でも要る) | `core/src/ai_backends.rs` (新)、`core/src/llm.rs`、`core/src/settings.rs` の生成の試験 |
| 行の読み込み (`normalize_ai_endpoints`) は、表に無い項目を捨てる。サービスごとの `if` は無くなった。どの行も `id` を持つ (無ければ service・url・model から作る) | `core/src/config.rs` |
| 用途の割り当て `AiAssignments` を設定 `ai_assignments` (env `AI_ASSIGNMENTS`) の 1 行に。チャットの既定・キャプション・字幕の翻訳・読み上げ・分離・画像生成・音楽生成。行の `caption`・`chat_default` は消した (移行のコードは無い)。解決は `rows_for` の 1 つで、`llm_models(rows, assignments)` と `Settings::llm_models()` がそれを使う | `core/src/ai_backends.rs`、`core/src/settings.rs`、`core/src/config.rs`、呼び手 (`ai_chat/`・`benchmarks/`・`rag_index_worker/`) |
| `GET /api/fs/config/ai-backends` (管理者だけ): 行ごとの状態 (`id`・`RowReach`・死活・遅れ・誤り・busy・モデルが載っているか・測るかの既定)・用途ごとの行 (既定を当てたあと、割り当てたか)・env が固定している設定と変数名 (`pinned`)。要求の中で何も調べない。自動の答え (`auto`: 画像・文脈長・思考) は T2 が写しを作ってから足す | `src/api/ai_backends.rs` (新)、`src/api/mod.rs`、`routes.ts` の `configAiBackends`、`api.generated.ts` |
| 死活の巡回が「載っているか」も覚える: Ollama は `/api/ps` (巡回の 1 回に 1 つ足した)、AI サービスは `/api/ai/status` の `loaded`。ai-worker の `status` は最上位に `loaded` を出す (Whisper は前から出していた) | `core/src/llm.rs` (`ServerState::Up.resident`)、`src/services/liveness.rs`、`apps/ai-worker/main.py` |
| 既定のエンドポイント表を Rust の 1 つに。セットアップは表を作らず、入れたサービスの名前 (`AI_INSTALLED_SERVICES`) を backend.env に書く。Ollama の行は `OLLAMA_HOST` (backend.env にも書くようにした) に向ける。`installed_ai_endpoints_json` を消した | `core/src/config.rs` (`default_ai_endpoints`)、`LlmProvider::local_url`、`setup/lib/ai-services.sh` (`installed_ai_services`)、`setup/container/40-env-files.sh`、`setup/host/20-config.sh`、`setup/host/10-settings.sh` |
| 今のフォームの追従: 「チャット既定」のラジオと「RAG index に使う」は `ai_assignments` を読み書きする。キャプションの既定はサーバーの答え (`uses`) を出す。行を消すとその id を割り当てから外す | `components/Config/aiAssignments.ts` (新)、`UnifiedConfigForm.tsx`、e2e の模擬 (`admin.mjs`) |
| 文書: TOML の例・`docs/ai-features.md`・`docs/setup.md`・`docs/AI_Chat.md`・`docs/settings-reference.toml` | |

## 判断

- **用途の割り当てを行の旗から設定 `ai_assignments` に移した。** W0 の案の (a) で、ユーザーが 10-23 に決めた。

- **行は「どこで何が動いているか」、割り当ては「何に使うか」。** 行の旗 (`caption`・`chat_default`) だと、新しい用途 (読み上げ・分離・生成) のたびに行に旗が増え、1 行にしか立てられない旗の検査が散る。割り当ては行を `id` で指す。表に無い id や、その用途を受けられない行の id は飛ばして既定に戻す (行を消しても保存が通る)。
- **キャプションの既定は「チャットの行、ただし公開の API の行なら無し」。** インデックスは全画像と全フレームを送るので、割り当てていないのに課金のある API へ流れてはいけない。前は TOML で書いた表に `caption` が無ければキャプションは付かなかった。今はチャットの行がこの機械か別のノードにあればそこに付く。字幕の翻訳の既定は、利用者が操作するものなのでチャットの行のまま。
- **思考の 3 つの項目 (T1 の `thinking`・`thinking_level`・`thinking_wire`) も表の `RowField` にした。** 送り方の選べる値は系統ごとに `thinking_wires` として表に載り、系統に無い値は読むときに捨てる。新しい系統 (`tts`・`separation`・`image-gen`・`music-gen`、S1) は、今は `benchmark` だけを持ち、それぞれの用途 (読み上げ・分離・画像生成・音楽生成) を受ける。行の上限などの項目は U1・N1・R1 が足す。
- **Anthropic の行は `temperature` を持たない** (表の `row_fields`)。今のモデルの多くが標本化の値を 400 で断る (方針 T の決めたこと 9)。行が持たないので `LlmModel.temperature` は `None` になり、送らない。T3 で送る側に足すことは無くなった。
- **Ollama の行は `images` を持たない。** Ollama は `/api/show` で必ず答えるので、行の値は効かなかった。
- **「載っているか」は巡回で覚える。** 画面の行の状態のために、要求の中で `/api/ps` を呼ばない (ai-liveness-polling)。
- **既定の表は 1 つ。** シェルが同じ形の JSON を組み立て、試験で Rust と一致を見ていた 2 本立てをやめた。シェルは何を入れたかだけを渡す。

## 試験

- `cargo test -p rag-core --lib`: 新しい試験 (表の行・測るかの既定・用途の解決・割り当ての厳しい読み・既定の表と `OLLAMA_HOST`・行が持つ項目)、`setup_script` の `the_setup_tells_the_backend_what_it_installed` (render の backend.env に `AI_INSTALLED_SERVICES` が出て、`AI_ENDPOINTS` は空)、Anthropic の本体に `temperature` が無いこと、画像の判断 (割り当て)。
  落ちたのは環境の理由の `converter_sandbox` の 1 本と、`logging::source_tree_logs_through_tracing_not_the_console` (段 A0 のコミットが足した `src/api/ai_chat_view.rs` の console 出力で、この段とは関係しない)。
- `cargo test -p fs --lib`: `api::ai_backends` の報告の試験、管理者だけの経路の試験に `/api/fs/config/ai-backends` を足した。落ちたのは既知の 2 本 (`child::a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice`、環境の理由)。
- `cargo clippy --workspace --all-targets -- -D warnings`: このホストの clippy (1.93) は、触っていない 3 か所 (`openai_compat.rs:788` の nonminimal_bool・`scratch.rs:138` の unnecessary_cast・`vfs/link.rs:31` の collapsible_else_if) で落ちる。その 3 つの lint を外すと警告 0。
- 生成物 (`api.generated.ts`・`settings.generated.ts`) の差分の試験。
- `scripts/check-settings-registry.sh`、`docs/settings-reference.toml` を `./async-setup.sh settings --toml` で作り直した。
- ai-worker: `tests.test_device_status_api` (dev の venv の unittest)。
- フロント: `tsc --noEmit`、vitest (`aiAssignments.test.ts`、`UnifiedConfigForm.test.tsx` に割り当ての表示)。
- shellcheck はこのホストにも dev にも無く、流していない。

## 実機で確かめていないこと

- dev のバックエンドへは入れていない (共有の dev は読むだけの約束)。次に入れたとき: 設定画面の「チャット既定」と「RAG index に使う」が今の割り当てを出し、保存で `ai_assignments` に入ること。`GET /api/fs/config/ai-backends` の `loaded` が Ollama のモデルと AI サービスで出ること。
- セットアップを流し直した dev で、backend.env に `AI_INSTALLED_SERVICES` と `OLLAMA_HOST` が出て、`AI_ENDPOINTS` を書いていない環境の既定の表が今と同じ行になること。
- 保存済みの DB の `ai_endpoints` に残る `caption`・`chat_default` は読むときに捨てる。割り当ては空 (既定) から始まる: キャプションはチャットの行 (公開の API の行でなければ) に付く。dev で前と同じ行に付くかを見る。
