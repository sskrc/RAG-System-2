# 利用者が選べる思考の深さ (2026-10-24)

方針は [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の T (決めたこと 13、段 T6)。

ユーザーの指示 (10-24): 「管理者は、ユーザーが使える思考レベルを指定できるようにする。ユーザーはその中から使う。」
それまでは、深さは管理者が行ごとに決め、利用者は ON/OFF だけだった。

## 何を変えたか

| 層 | 変更 | 場所 |
| --- | --- | --- |
| 行の項目 | `thinking_levels` (`low`・`medium`・`high` の部分集合)。解析は知らない値を値だけ捨て、重複を除き、low・medium・high の順にし、空は無しにする。LLM 以外の行では捨てる | `core/src/config.rs`・`core/src/ai_backends.rs` (`RowField::ThinkingLevels`)・`core/src/llm.rs` (`row_fields`) |
| 規則 | `offered_levels` (並べ方)・`pick_level` (利用者の値は、行が許したときだけ。許可外は行の既定)・`choosable_levels` (思考する行で、送り方に深さがあるときだけ選べる) | `core/src/thinking.rs` |
| 要求 | `ChatRequest.thinking_level`。`LlmClient::with_thinking_level` が持ち、`thinking()` の 1 か所で `pick_level` を通す。サブエージェントの子は親の選択に従う (子の行が許さなければその行の既定)。承認待ちの委任カードにも `parent_thinking_level` を持たせる | `src/ai_chat/{mod,runtime,provider,subagent}.rs` |
| 状態 | `ChatModelRow.thinking_levels` (選べる深さ。選べないときは空)。巡回で覚えた答えから `ModelAnswers::choosable_levels` が決める | `src/services/model_answers.rs`・`src/ai_chat/provider.rs` |
| 入力欄 | 思考の切り替えの横に深さの選択 (`SelectMenu`)。選べる深さがある行だけ。`always` の行は深さだけ。`toggle` の行で OFF のときは出さない。`localStorage` の `aiChat.thinkingLevel.<uid>`。行が許さない深さは行の既定に戻す | `ComposerThinkingToggle.tsx`・`useChatAgentSettings.ts`・`useChatThread.ts` |
| 設定画面 | 行に「利用者が選べる深さ」(チェック 3 つ)。「思考の深さ」は「既定の深さ」にした | `Config/AiBackends/LlmFields.tsx` |

## 決めたこと

- **許可外の値は拒まず、行の既定に落とす。** 検査はサーバーが必ず行う。古い画面や壊れた要求が 400 になるより、行の既定で答えるほうが、管理者の指定を守ったまま止まらない。
- **OFF は OFF のまま。** `toggle` の行で利用者が OFF にしたら、深さを選んでいても何も送らない (`Off`)。
- **選べる深さの規則は 1 か所。** `choosable_levels`。`/ai/status` もこの規則で答える。送り方が `chat_template_kwargs` の行には深さが無いので、管理者が指定しても出さない。

## 試験

- `thinking.rs`: `pick_level`・`offered_levels`・`choosable_levels` (許可外・無し・思考しない行・送り方に深さが無い行)。
- `config.rs`: 解析 (知らない値・重複・空・文字列・LLM 以外の行)・往復。
- `llm.rs`: OpenAI 互換 (`reasoning_effort`)・Ollama (`think`)・Anthropic (`output_config.effort`) の本体に、許可した深さだけが載ること。許可外・未選択は行の既定。OFF は `none`。選べる深さの無い行は選択を無視する。
- `provider.rs`: 親と子の行で、許可が違うときの深さ。
- `model_answers.rs`: 答えを聞く前・拒まれた・`chat_template_kwargs`・行の指定だけの行。
- フロント: `useChatAgentSettings` (一覧・保存・許可されない行で行の既定・壊れた保存値)、`ComposerThinkingToggle` (出る・出ない条件)、`BackendRowCard` (管理者のチェック)。
- e2e `thinking-depth-is-sent`: 深さを選んで送ると、要求に `thinking_level: high` と `thinking: true` が載る。

## 確かめていないこと

- 実物のモデル・サーバーで、深さが応答に効くか (Ollama の gpt-oss 以外・Anthropic の実物)。T5 と一緒に dev で見る。
- dev に入れて、管理者が深さをチェックしたあとの `/ai/status` と入力欄 (dev の更新は別の作業)。
