# チャットの生成速度 (tok/s) を出すための材料 (2026-11-26)

利用者の依頼: 別のハーネス (DeepSheekHarness) は「今回の生成が何 tok/s だったか」を出す。RAG-System のチャットにも足せるか。

足すには「出したトークンの数」と「出すのにかかった時間」が要る。この文書は、その 2 つがいまどこにあり、どこに無いかの調べ。直し方は `chat-generation-speed-2026-11-26.md` (plan) に書く。

## トークンの数はある

- 1 歩 (モデルを 1 回呼ぶこと) の終わりに、`AssistantReply.usage` (`ContextUsage`) が `completion_tokens` を持つ。AI-Router へは Anthropic の形 (`router_call::call` → `anthropic_compat::send_message`) で、外の API へは `llm_models.chat` で呼ぶ。どちらも同じ `ContextUsage` になる。
- AI-Router の流れでは、`message_delta` の `usage.output_tokens` がこの数になる (`llm_calls.rs` の試験 `what_a_step_on_ai_router_read_is_said_at_its_end`)。考え (thinking) のトークンも入っている。
- 止めた歩・サーバーが数を言わない歩では `usage` が `None`。

## 時間は無い

- AI-Router の返す流れに、サーバーの側で計った速度は載っていない。llama-server の `timings` (`predicted_per_second`) を読むのは `llm-wire` の `openai_compat.rs` だけで、`ChatReply.timings` に入れたまま、AI-Router の `/v1/messages` の流れには出していない (ai-router のリポジトリを `timings` で検索して、当たるのは `llm-wire` と whisper のものだけ)。
- 外の API (Anthropic・OpenAI 互換) も、生成の時間は返さない。
- AI-Router の上流 (行の系統ごと) が返すもの。`llm-wire` のコードで確かめた:

  | 系統 | トークン数 | 生成の時間 | AI-Router は流すか |
  | --- | --- | --- | --- |
  | `openai` (llama-server・OpenAI 互換) | `usage.completion_tokens` (`stream_options.include_usage` を付けて頼む) | llama-server だけが最後の断片に `timings` (`predicted_n`・`predicted_ms`・`predicted_per_second`)。`ChatReply.timings` に読むが、`AssistantReply::from_wire` で捨てる | 数だけ |
  | `ollama` | `done` の断片の `eval_count` (`ollama_usage`) | `eval_duration` (ns) を返すが、`llm-wire` は読まない | 数だけ |
  | `anthropic`・`strata` | `message_delta` の `output_tokens` | Anthropic の形には無い (strata のサーバーが形の外で返すかは見ていない) | 数だけ |

- dev の AI-Router (`jevk5-4b`、上流は OpenAI 互換) に `/v1/messages` を流して見た (2026-11-26)。`message_start` (`output_tokens: 1`)、本文の断片、`message_delta` (`input_tokens: 24, output_tokens: 81`) の順で来て、時間の情報は無かった。`message_start` から `message_delta` まで 1.4 秒 (約 57 tok/s)。
- dev の LLM の上流はどれも OpenAI 互換か strata で、Tailscale の向こうの機械にある (`100.x`)。上流を直接呼んで `timings` が実際に来るかは確かめていない (行の鍵を使って上流を直接呼ぶのは、権限の判定で止められた)。
- AI-Router の外の行 (`ai_chat_connections` の外の API) は AI-Router を通らない。
- したがって、どの行にも使える時間は RAG-System の側で計るものだけ。計れる場所は `StepEvents` (`chat/harness/src/llm_calls.rs`)。両方の道の断片がここを通る。
  - `content`・`thinking`・`tool_draft` (書きかけのファイル) は断片ごとに来る。
  - 道具の呼び出しの引数は、書きかけとして見せる道具 (`drafted`) のものしか来ない。それ以外の呼び出しは、最後の断片のあと黙って作られ、呼び出しが返ったときに終わる。
  - `RouterSink::waiting` は、AI-Router の待ち (枠・順番・読み込み) を知らせる。言葉が流れたあとで待ちが来ることもある (同じ流れの後の歩)。
- 待ち・モデルの読み込み・プロンプトの読み込み (prefill) は、最初の断片より前に済む。最初の断片から呼び出しの終わりまでが、ほぼ生成 (decode) の時間になる。
- AI-Router のベンチマーク (`router/src/benchmark/measure.rs` の `tokens_per_second`) も同じ取り方をしている: (トークン数 − 1) ÷ (最初の断片から終わりまで)。2 トークン未満・1 ms 未満なら速度を言わない。

## 置き場所が無い

- 歩ごとの `usage` は `ChatSessionState.context_usage` に入るが、**最後の歩で上書き**される (`agent_step.rs`)。窓の目盛りのためのもので、ターン全体の合計ではない。
- それを保存するのは**セッション**の行 (`ai_chat_sessions.last_prompt_tokens`・`set_context_usage`)。メッセージの行 (`ai_chat_messages`) には、生成の数も時間も無い。
- ターンの終わりの道: `ChatSessionState` → `TurnEvent::TurnEnd` (`src/ai_chat/turns/run.rs`・`turns/wire.rs`) → `chat_turn.rs` が読み、画面へ `LoopEvent::Metadata` (final)、保存へ `TurnResult` → `finish_turn` → `finish_message`。
- 承認のあとの続き (同じ答えの行に足す) は `merge_with_existing` を通る。
- 保存したメッセージは `MessageView` (`chat/contract/src/conversations.rs`) で画面へ。画面は `hydrateStoredMessage` (`chatSessionsApi.ts`) で読む。
- 画面で答えの下にあるのは「答えた行」(`answeredBy`、`ChatMessage.tsx`) だけ。束 (bundle) のときしか出ない。
- 副エージェント (`task`) の歩は、`streams()` が偽で、`context_usage` を書かない。
