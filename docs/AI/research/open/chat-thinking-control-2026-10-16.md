# AI チャットで思考 (Thinking) を切り替えるための現状 (2026-10-16)

直し方は [chat-features-2026-10-22.md](../../plan/open/chat-features-2026-10-22.md) の T に書く (2026-10-22 に、新機能の方針と 1 つにまとめた)。ここは事実だけを置く。

2 節の経路 (`backend_for`・`OllamaConfig`/`OpenAiConfig`) は、その後に `core/src/llm.rs` の `LlmClient` 1 つへ変わった。今の形は [chat-features-current-state-2026-10-22.md](chat-features-current-state-2026-10-22.md) の T。

## 1. 受け取る側はあり、送る側が無い

- 受け取る側は動いている。Ollama の `message.thinking` (`ai_chat/ollama.rs` の stream 読み) と、OpenAI 互換の `reasoning_content` / `reasoning` (`common/openai_compat.rs` の `StreamAccumulator`) を読み、`thinking` イベントで画面に流す。結果は `final_thinking` として会話に保存される (`ai_chat/runtime.rs`)。
- 送る側には、思考の指定が 1 つも無い。
  - Ollama の本体は `model` / `messages` / `stream` / `options{temperature, num_ctx}` だけ (`ollama_chat_once`)。`think` は付けない。
  - OpenAI 互換の本体は `build_chat_body` が作る。`model` / `messages` / `tools` / `temperature` / `max_tokens` / `stream` / `stream_options` だけ。`reasoning_effort` も `chat_template_kwargs` も無い。
- したがって、いまの思考の有無は、モデルとサーバーの既定で決まっている。利用者も管理者も変えられない。

## 2. モデルの行と要求の経路

- LLM の行は `AiEndpoint` (`common/config.rs`)。`temperature`・`context_length`・`confirm_reads` のように、行ごとの任意の項目を JSON で持つ。TOML には出ていない (`ai_endpoints` は 1 本の JSON)。フロントの `parseAiEndpoints` (`types/config.ts`) は、知らない項目を往復で落とす作りなので、項目を足すときは必ずそこにも足す。
- チャットの要求は `ChatRequest.model_id` で行を選ぶ (`selected_chat_model` → `backend_for(row)` → `ChatBackend::{Ollama, OpenAi}`)。`chat_once` の呼び手は 4 か所:
  - 本編のターン (`runtime.rs`)
  - サブエージェント (`subagent.rs`)。自分の行の `backend_for` を使う
  - 会話の題名づけ (`persistence.rs`)
  - Ollama のテスト用の呼び出し
- 行の設定は `ChatBackend` の `OllamaConfig` / `OpenAiConfig` に写されて、`*_chat_once` へ届く。`chat_once` の引数は増やさずに、設定の側へ足せる形になっている。
- モデルの切り替えの一覧は `/ai/status` の `models.chat.available` (`status_payload.rs`)。フロントの型は `ChatModelOption` (`chatTypes.ts`)。切り替えの選択は localStorage の `aiChat.modelId` (`chatPreferences.ts`)。
- 管理画面の行の編集は `components/Config/UnifiedConfigForm.tsx`。`openai` 以外に変えるときは、`api_key`・`temperature`・`context_length` を落とす。

## 3. 「思考できるか」を知る手段 (実測)

dev の Ollama 0.30.7 で `POST /api/show` を叩いた。

| モデル | `capabilities` |
| --- | --- |
| gemma4:e4b | `completion, vision, audio, tools, thinking` |

- Ollama は、思考に対応するかを `capabilities` の `thinking` で答える。`vision` を同じ場所から読む既存のコード (`ollama_show_response_supports_images`) と同じ形で読める。
- **段階の一覧は、どの経路にも無い。** Ollama の `think` は bool か、gpt-oss 系だけの `low`/`medium`/`high`。この違いは `/api/show` に出ない。OpenAI の `/models` は id などしか返さない。llama-server の `/props` で何が見えるかは、まだ確かめていない。
- 以下は私の知識で、dev では確かめていない (方針の段 0 で測る):
  - Ollama は、思考に対応しないモデルに `think` を付けるとエラーを返す。
  - gpt-oss は `think: false` を受けても止まらない。
  - OpenAI の `reasoning_effort` は、推論モデル以外ではエラーか無視になる。
  - llama-server は、テンプレートの変数を `chat_template_kwargs` (例: `enable_thinking`) で受ける。

## 4. 関係する既存の方針

- 要求の中でサービスの死活を調べない ([ai-liveness-polling-2026-10-16.md](../../plan/done/ai-liveness-polling-2026-10-16.md))。`/ai/status` のために、要求の中で `/api/show` を叩く作りにはできない。
- 「モデルの名前から能力を推定しない」(`context_length` の扱い。memory の llm-provider-openai-compat)。
- 一般ユーザーには、サービスの場所 (URL) などを渡さない (SR-51)。
