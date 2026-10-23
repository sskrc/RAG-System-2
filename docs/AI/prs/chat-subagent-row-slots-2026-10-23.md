# 行 1 本でもサブエージェントを出し、行ごとの同時数を管理者が決める: バックエンド (段 L1 の一部、2026-10-23)

方針は [chat-features-2026-10-22.md](../plan/open/chat-features-2026-10-22.md) の L。
設定画面の「同時に送る数」の欄は、設定画面を作り直す段 W2 の後に入れる。実機での前後の測定もまだ。

## 何を変えたか

- **`task` を行 1 本でも出す。** `subagents_available` は「委任できる行が 1 本以上」になった (会話の行も数える)。
  `run_task_tool` の同じ関所も同じ関数を通る。子の行の選び方 (`pick_subagent_row`) は前のまま: 別の行があればそちら、無ければ親の行。
  外部の API の行に子を送らない規則 (SR-45) は変えていない。ローカルの行と外部の API の行が 1 本ずつなら、ローカルの親の子はローカルの行で走る。
- **行の項目 `max_parallel`** (`AiEndpoint`・`LlmModel`)。無いと 1。系統やグループで既定を変えない。2〜64 を受け、上は 64 に切る。0 と 1 は「無い」と同じ。LLM でない行は持たない。
- **行ごとのスロット** (`src/services/llm_slots.rs`、`AppContext::llm_slots`)。行の id ごとにセマフォを 1 つ持ち、`chat_once` が呼ぶ間だけ 1 つ取る。
  チャットの本編・サブエージェント・題名づけが同じ `chat_once` を通る。字幕の翻訳 (段 I) も同じものを通す。
  親は子を待つ間スロットを持たないので、`max_parallel` = 1 の行でも親と子は順に走る。待っている間にターンが止められたら、空の返事で戻る。
  `max_parallel` を変えて保存すると、その行は次の呼び出しから新しいセマフォを使う (今走っている呼び出しは古い方で終わる)。
  インデックスのキャプションは GPU の順番待ち (`common::arbiter`) にいるので数えない。
- `docs/ai-features.md` の「LLM 行が 2 本以上あるとき」を直した。

## 試験

- `config::…::a_row_takes_one_call_at_a_time_unless_raised`: 既定 1・上限・0・LLM でない行・`to_endpoint` の往復。
- `services::llm_slots::tests::a_row_takes_its_limit_and_no_more`: 1 本の行は 2 本目を待たせる、別の行は待たない、上げた上限が効く。
- `ai_chat::provider::chat_once_tests::a_row_takes_its_calls_up_to_its_limit`: 1 本の行に 3 つの呼び出しを同時に渡すと、サーバーが同時に受けるのは 1 本。2 本の行なら 2 本。
- `tool_spec::tests::the_chat_offers_the_table`: 行 1 本で全部のツール (`task` を含む) が出る。
- `subagent::tests`: 行 1 本で出ること、外部の API の行に子を送らないことの試験を直した。
- `settings.generated.ts` を生成し直した。

## 確かめていないこと

- dev の実機で、親と子が同じ行のとき、親の KV の写しが子の要求で追い出されて親の次のステップが遅くなるかの前後の測定 (方針 L の注意)。
- 画面の「同時に送る数」の欄 (段 W2 の後)。
