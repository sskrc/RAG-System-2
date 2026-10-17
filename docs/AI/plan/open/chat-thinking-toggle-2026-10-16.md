# AI チャットの思考 (Thinking) を、利用者が ON/OFF し、管理者が深さを決める (2026-10-16)

調査: [chat-thinking-control-2026-10-16.md](../../research/open/chat-thinking-control-2026-10-16.md)。

## 何をするか

思考に対応するモデルでは、チャットの入力欄の横で、利用者が思考を ON/OFF できるようにする。初期値は ON。

思考の深さ (`low`・`medium`・`high`) は、利用者には選ばせない。管理者が、モデルの行ごとに設定画面で決める。

いまは、思考の指定をどちらにも送っていないので、思考の有無はモデルとサーバーの既定で決まる。送る側を足し、その指定をどこで決めるかを分ける。

| 誰が | 何を決める | どこで |
| --- | --- | --- |
| 管理者 | そのモデルが思考に対応するか (自動判定を上書き)、思考の深さ、送り方 | 設定画面のモデルの行 |
| 利用者 | 思考を使うか (ON/OFF) | チャットの入力欄。ブラウザごとに覚える |

## 決めたこと

1. **対応しないモデルには、思考の指定を一切送らない。** 対応しないモデルに `think` や `reasoning_effort` を送るとエラーになりうる。「対応する」と分かった行にだけ付ける。入力欄の切り替えも、対応する行を選んでいるときだけ出す。
2. **対応の判定は、管理者の指定 → 自動判定の順。** 名前からは推定しない。
   - 行の `thinking_support` (真・偽) があれば、それに従う。
   - 無ければ、Ollama の行は `/api/show` の `capabilities` に `thinking` があるか。llama-server の行は `/props` で分かるか (段 0 で測る。分からなければ「分からない」)。
   - どちらでも分からない行 (クラウドの API など) は、対応しない扱い。管理者が真にしたときだけ、切り替えが出る。
3. **自動判定は要求の中では行わない。** [ai-liveness-polling](../done/ai-liveness-polling-2026-10-16.md) の方針どおり、`/ai/status` は写しを読むだけにする。判定の写しは、API のサーバーが起動時、設定の保存時、10 分ごとに、Ollama の行の `/api/show` (と段 0 で決まれば llama-server の `/props`) を調べて作る。能力は滅多に変わらないので、間隔は長い。ai-liveness-polling の段 2 (巡回の常駐) が入ったら、この調べをその巡回に載せる。まだ調べていない行は「分からない」で、切り替えは出さない。
4. **ON/OFF は、利用者の要求ごとに送る。** `ChatRequest.thinking: Option<bool>`。無い (None) は ON。ブラウザの `localStorage` の `aiChat.thinking` に覚え、初期値は ON。承認のあとの続きの要求 (`operationFollowUp.ts`) にも同じ値を付ける。
5. **指定の解決は 1 か所。** `ai_chat/provider.rs` に `ThinkingMode` (`Unsent`・`Off`・`On(Option<Level>)`) と、`(行, 要求の値) → ThinkingMode` の関数を 1 つ置く。結果は `backend_for` が `OllamaConfig` / `OpenAiConfig` の項目として持たせる。`chat_once` の引数は増やさない。2 つの送り口は、その項目を読んで本体に足すだけにする。
   - 対応しない行 → `Unsent`
   - 対応する行で OFF → `Off`
   - 対応する行で ON → `On(行の thinking_level)`
6. **送り方は 3 通り。**
   - Ollama: トップレベルの `think`。`Off` は `false`、`On` で深さが無ければ `true`、あれば `"low"` などの文字列。
   - OpenAI 互換の `reasoning_effort` 方式 (OpenAI などクラウド): `On` で深さがあれば `reasoning_effort: <深さ>`。深さが無ければ付けない。`Off` は `reasoning_effort: "none"`。
   - OpenAI 互換の `chat_template_kwargs` 方式 (llama-server・vLLM): `chat_template_kwargs: {"enable_thinking": true|false}`。この方式に深さは無い (深さは使われない)。
   - どちらの方式を使うかは、OpenAI 互換の行の `thinking_wire` (`reasoning_effort` か `chat_template_kwargs`)。既定は段 0 の測定で決める (暫定: `/props` に答える行は `chat_template_kwargs`、答えない行は `reasoning_effort`)。
7. **送って断られたら、思考の指定を外して 1 回だけ送り直す。** 本体が 4xx で、エラーの文に `think`・`reasoning`・`thinking` が含まれるときだけ。`ensure_ollama_model_available` が「モデルが無い」で 1 回だけ再試行するのと同じ形。再試行したら、その行をこのプロセスの間は `Unsent` 扱いにして、毎回の無駄を省く (ログに WARN を 1 回)。
8. **思考を切れないモデルがある。** gpt-oss は `think: false` を受けても止まらない、と私は理解している (段 0 で確かめる)。そのモデルでは、OFF にしても思考は出る。管理者が `thinking_support` を偽にすれば、切り替えは出なくなる。これはモデルの制約として、設定画面の説明に書く。
9. **思考を使わない呼び出しは、思考を切る。** 会話の題名づけ (`persistence.rs`) は `Off` にする (題名に思考は要らず、遅くなるだけ)。サブエージェント (`subagent.rs`) は、親のターンの ON/OFF に従い、深さは子の行のものを使う。画像の解析・RAG のキャプションは、このチャットの経路ではないので変えない。
10. **深さの値は 3 つだけ。** `low`・`medium`・`high`。設定画面は選択式にし、バックエンドの解析は、これ以外の文字列を捨てる。空は「サーバーの既定」。

## しないこと

- 利用者が深さを選べるようにすること。管理者の設定だけにする。
- モデルの名前から、思考に対応するかや深さを推定すること。
- 思考の長さの上限 (トークン数) の設定。
- 会話の途中で ON/OFF を変えたときに、過去の思考を消す・つけ直すこと。思考は、その回に出たものを保存しているだけ。
- Anthropic の Messages API ネイティブの思考 (`thinking: {type, budget_tokens}`)。`llm-provider-openai-compat` の後段の話で、ここには含めない。

## 段

| 段 | 内容 | 状態 |
| --- | --- | --- |
| **0** | dev で実測して、research に追記する。(a) Ollama の gemma4:e4b に `think` の true・false・文字列を送った結果。(b) llama-server (Qwen3-1.7B) の `/props` の中身と、`chat_template_kwargs.enable_thinking`・`reasoning_effort` が効くか。(c) 対応しないモデルに送ったときのエラーの文。結果で、決めたことの 2・6・7 を直す | |
| **1** | バックエンドの行: `AiEndpoint` と `LlmModel` に `thinking_support`・`thinking_level`・`thinking_wire` を足す。解析 (3 値以外は捨てる)・`to_endpoint` での往復・テスト | |
| **2** | バックエンド: 対応の判定の写し (Ollama の `/api/show`、段 0 次第で llama-server の `/props`) と、起動時・保存時・10 分ごとの調べ。`/ai/status` の `models.chat.available` に `thinking: {supported: true/false/null}` を足す (深さは一般ユーザーに渡さない) | |
| **3** | バックエンド: `ChatRequest.thinking`、`ThinkingMode` と解決の関数、2 つの送り口への追加、断られたときの再送、題名づけは `Off`、サブエージェントは親に従う。モック サーバーで本体を捕まえるテスト (対応しない行には指定が無い・OFF・ON と深さ・断られて外して再送) | |
| **4** | フロント: `AiEndpointEntry` と `parseAiEndpoints` に 3 項目を足して往復させる。設定画面の行に「思考」(自動・対応する・対応しない)、「思考の深さ」(既定・low・medium・high)、OpenAI 互換の行だけ「送り方」。入力欄の ON/OFF の切り替え (`aria-pressed`・`aria-label`+`title`、`localStorage` の `aiChat.thinking`、対応しない行・分からない行では出さない)。要求と承認の続きの要求に値を付ける。日本語・英語の文言。`controlNames`・`parseAiEndpoints` 往復のテスト | |
| **5** | dev の実機: gemma4:e4b で ON/OFF を切り替え、思考の表示が出る・出ないこと。対応しない行で切り替えが出ないこと。llama-server の行。管理者が深さを変えて、送った本体が変わること。バックエンドの再起動を伴うので、[device-verification-pending-2026-10-13.md](../../research/open/device-verification-pending-2026-10-13.md) に書く | |
| **6** | `docs/ai-features.md` に、行の 3 項目と、ON/OFF の挙動を書く。記録を `prs/` に残す | |

## 確かめ方

- 段 1・3: バックエンドのテスト。対応しない行の本体に `think`・`reasoning_effort`・`chat_template_kwargs` が無いこと。`thinking: false` で OFF の指定が出ること。深さの設定が `reasoning_effort` と Ollama の `think` の文字列に届くこと。断られたあとの再送で指定が外れること。
- 段 2: 要求の中で `/api/show` を呼ばないこと (`/ai/status` が、応答しない Ollama の行があっても、写しを返してすぐ終わる)。
- 段 4: フロントのテストと、無認証 dev の実画面を、共有の dev に書かない形 (`/api/*` を CDP で模擬する) で見る。切り替えの位置が、モデルのメニューと並んで、狭い幅でも収まること。
- 段 5: 実機。

## 未確定

- gpt-oss 系の OFF (決めたことの 8)、Ollama の `think` に文字列を渡したとき bool しか受けないモデルがどう応えるか、llama-server の深さの渡し方。段 0 で測ってから、段 1 以降の細部を決める。
