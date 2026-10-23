# 思考の ON/OFF と深さ: バックエンド (段 T0〜T3、2026-10-23)

方針は [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の T。
測った結果は [chat-thinking-control-2026-10-16.md](../research/open/chat-thinking-control-2026-10-16.md) の 5 節。
画面 (段 T4) と実機 (段 T5) はまだ。

## 何を変えたか

| 段 | 変えたこと | ファイル |
| --- | --- | --- |
| T0 | dev の Ollama (gemma4:e4b) と、一時的に立てた llama-server で、思考の指定の効き方を測った | research の 5 節 |
| T1 | 行の項目 `thinking` (toggle/always/none、無いと自動)・`thinking_level` (low/medium/high)・`thinking_wire` | `core/src/thinking.rs`・`core/src/config.rs`・`settings.generated.ts` |
| T2 | サーバーが答える思考の対応を `ModelFacts.thinking` に読み、巡回で行ごとに覚えて `/ai/status` に出す | `core/src/llm.rs`・`ollama.rs`・`openai_compat.rs`・`src/services/model_answers.rs`・`liveness.rs`・`ai_chat/provider.rs`・`api.generated.ts` |
| T3 | 要求の ON/OFF・送る値の解決・4 通りの送り方・Anthropic の署名の往復・温度を送らない・断られたら外して再送・題名とベンチマークは最小 | `core/src/thinking.rs`・`llm.rs`・`ollama.rs`・`openai_compat.rs`・`anthropic_compat.rs`・`ai_chat/{mod,runtime,provider,persistence,prompt,subagent,status_payload}.rs` |

### 型と解決 (`core/src/thinking.rs`)

- `ThinkingSupport` (`toggle`・`always`・`none`)・`ThinkingLevel`・`ThinkingWire` を行の型にした。
  知らない値 (`xhigh`、`auto` など) は `parse_ai_endpoints` が項目だけ捨て、行は残す。系統に合わない `thinking_wire` は `LlmProvider::thinking_wires` で外す。
- 送る値は `resolve` の 1 か所で決める。行の設定 → サーバーの答え → 呼び手の求め (`ThinkingAsk`: On・Off・Least) の順。
  対応すると分からない行は `Unsent` (何も送らない)。`always` の行は OFF でも深さを送り、`Least` (題名・ベンチマーク) なら `low`。
- 送り方は系統ごとのワイヤ層が本体に足す (`ollama::apply_thinking`・`openai_compat::apply_thinking`・`anthropic_compat::apply_thinking`)。
  - Ollama: `think` に false・true・深さの名前。
  - OpenAI 互換: `reasoning_effort` (OFF は `none`、深さが無ければ付けない) か、`chat_template_kwargs.enable_thinking`。
    既定は、`/props` に答える行 (llama-server) が `chat_template_kwargs`、答えない行が `reasoning_effort` (T0 で llama-server は `reasoning_effort` が効かないと確かめた)。
  - Anthropic: ON は `thinking: {type: adaptive, display: summarized}` と `output_config.effort`。OFF は行の送り方で `disabled` か `between_tools`。

### サーバーの答えの写し (`services/model_answers.rs`)

- Ollama は `/api/show` の `capabilities` の `thinking`、llama-server は `/props` の `chat_template` に `enable_thinking` があるか、Anthropic は常に思考。他の OpenAI 互換は何も言わない。
- 死活の巡回の後に、「つながる」行を 10 分ごと (設定の保存では全部) に `LlmClient::facts_without_pull` で尋ねて覚える。
  巡回が見つからないモデルを pull しないように、pull しない読み方を足した。
- `ChatModelRow` に `thinking` (行の設定、なければサーバーの答え。まだ尋ねていなければ null) と `images` を足した。`/ai/status` は写しを読むだけで、要求の中で尋ねない。

### 要求から送るまで

- `ChatRequest.thinking` (無いと ON)。`TurnModels::with_thinking` が行の `LlmClient` に付け、`on()` (サブエージェント) は親の ON/OFF のまま子の行の深さで送る。
  承認を待つ委任のカードは `parent_thinking` を持ち、承認の後の子もそれに従う。
- 題名づけは `Least` で呼ぶ。`measure` (ベンチマーク) も `Least` の解決を通す。前は Ollama に必ず `think: false` を送っていたが、今は思考すると分かったモデルにだけ送る。
- 4xx で文に `think`・`reasoning`・`effort` があるとき、思考の指定を外して 1 回だけ送り直す (`refusal_names_thinking`)。
  その行はこのプロセスの間 `ModelCatalog` の表で `Unsent` になり、WARN を 1 回出す。`/ai/status` もその行を `none` と出す。

### Anthropic

- `temperature` を送らない (`ChatBody` から項目ごと消した。キャプションも)。
- 蓄積器が `thinking`・`redacted_thinking`・`text` のブロックと `signature_delta` を集め、思考したときだけ `ChatReply.wire_blocks` に、来たままのブロックの列 (tool_use を含む) を持つ。
  `AssistantReply.wire_blocks` → `assistant_message_from_reply` がアシスタントのメッセージの `wire_blocks` に載せ、`convert_messages` がそのまま返す。
  OpenAI 互換の変換は知らない鍵を落とし、Ollama には外してから送る。会話の行には保存しないので、前のターンの思考は送らない。
- ターンの中のメッセージ列を切り詰める処理は今のコードに無いので、「切り詰めたときは思考のブロックを外す」は入れていない。切り詰めを足すときは、その場で `wire_blocks` を外す。

## 試験

- `cargo test -p rag-core --lib`: 足した試験は
  `thinking::tests` (解決・断りの見分け)、`config::…::a_row_keeps_how_its_model_thinks`、
  `llm::tests::{the_servers_say_whether_a_model_thinks, each_family_is_told_whether_to_think, a_refused_thinking_field_is_dropped_for_the_row, the_blocks_of_a_reply_go_back_to_anthropic_only}`、
  `anthropic_compat::tests::{thinking_is_adaptive_with_its_summary_and_off_is_the_rows_way, thinking_blocks_go_back_with_their_signatures, the_body_has_max_tokens_and_system_and_no_temperature}`。
  落ちる 2 件は関係しない (`converter_sandbox` はこのホストでマウント名前空間が作れない、`logging` の番人は段 A0 の試験の `eprintln!`)。
- `cargo test -p fs --lib -- ai_chat:: liveness model_answers the_frontend_types`: 240 件が通った。足した試験は
  `model_answers::tests` (行→サーバーの順・尋ねる時期)、`provider::chat_once_tests::the_switch_reaches_the_turn_and_its_children`。
- `settings.generated.ts`・`api.generated.ts` を生成し直した。フロントは `tsc` と `chatModelMenu.test.tsx` を通した。
- Anthropic は模擬のサーバーだけで確かめた (実物の API は呼ばない)。

## 実機で確かめていないこと

- dev のチャットで、gemma4:e4b の ON/OFF が画面で効くこと (段 T5。画面の切り替えは段 T4)。
- gpt-oss (`always`) と、思考に対応しないモデルに送らないことの実物 (dev に無い)。
- Anthropic の実物: `display: summarized` で思考が出ること、署名の往復、`between_tools`。
  承認の後の続きのターンは、保存した履歴から組むので、ツールの呼び出しの前の思考のブロックを持たない。
  公開の文書では、思考を有効にした要求で、最後のアシスタントのツール呼び出しに思考のブロックが無いと断られうる。
  断られた場合は、上の再送でその行の思考が外れる (動くが、その後そのプロセスでは思考しない)。実物で確かめるまで、この形のままにする。
