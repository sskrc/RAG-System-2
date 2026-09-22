# チャットのコンテキストウィンドウ残量を出せるか (2026-09-22)

「AI Chat に Claude Code のような『コンテキスト残り 42%』を出せるか」の調査。
結論だけ先に書くと**出せる**。分子 (使ったトークン) も分母 (ウィンドウ幅) も
すでにサーバー側に届いていて、どちらも `AssistantReply` に載せる前に捨てている。
足りないのはホスト型 API の分母だけ。

## 分子 — 使ったトークンは両プロバイダとも既に返ってきている

| 経路 | どこに来ているか | 今どうなっているか |
| --- | --- | --- |
| OpenAI 互換 | `oai::ChatReply.usage` (`prompt_tokens` / `completion_tokens` / `total_tokens`) | `common/openai_compat.rs` が `stream_options.include_usage` を**既に要求**していて、ストリームの usage チャンクも拾っている。`ai_chat/openai.rs` の `assistant_reply_from` が `usage` を写さずに落としている |
| Ollama | `/api/chat` の `done` チャンクの `prompt_eval_count` / `eval_count` | `ollama_chat_once` が `raw_chunks` に丸ごと積むだけで、誰も読んでいない |

`AssistantReply` (`ai_chat/mod.rs`) のフィールドは
`content` / `content_chunks` / `thinking` / `tool_calls` / `raw_chunks` の 5 つで、
usage を持つ場所がない。両経路の合流点がここなので、ここが唯一の欠けた配線。

`prompt_eval_count` を読んでいるコードはリポジトリに 1 か所もない
(`startup_benchmarks.rs` が `eval_count` を**速度計算のため**に読んでいるだけで、
これは出力トークン数であって入力ではない)。

## 分母 — ウィンドウ幅はプロバイダで 3 通り

| プロバイダ | 分母の出所 | 今の状態 |
| --- | --- | --- |
| Ollama | `ollama.rs` の `resolve_num_ctx(cfg, &show)` が**そのリクエストで実際に送った `num_ctx`** をすでに計算している (`/api/show` の `*.context_length` を `AI_OLLAMA_NUM_CTX_MIN/MAX` で丸めた値) | 値は関数内にあるが返していない。分母として最も正確 |
| llama-server (openai 行) | `/props` の `default_generation_settings.n_ctx` | `common/openai_compat.rs` に `props_context_length()` と `llama_server_props()` が**すでに実装済み**。ただし呼び出し元はテストだけで、本番コードからは 1 度も呼ばれていない |
| ホスト型 API (OpenAI 等) | なし | `/props` は `None` を返す設計。モデル名から推定するか、エンドポイント表に列を 1 本増やすしかない |

llm 行 (`LlmModel`) の現在の列は
`id / provider / service / url / group / api_key / model / label / caption / chat_default / temperature`
で、コンテキスト幅の列はない。

## 数字の意味 — Claude Code の残量計とは別物になる

そのまま「残り %」と書くと嘘になりかねない点が 3 つある。

1. **会話履歴は積み上がらない。** `runtime.rs` は `request.history` の
   **末尾 8 件しか**モデルに渡さない (`.rev().take(8).rev()`)。
   会話を続けてもプロンプトは単調増加しない。
2. **窓を埋めるのは 1 ターン内の tool ループ。** エージェントループは毎ステップ
   `loop_messages` を丸ごと投げ直し、tool 結果がそこに積まれていく。
   つまり圧迫が起きるのは「会話が長いとき」ではなく「1 ターンで tool を何度も回したとき」。
   ステップごとの `prompt_tokens` は前ステップを含む累積値なので、
   **最終ステップの `prompt_tokens` が「窓がどれだけ埋まったか」**であって、
   ステップ間で足し合わせてはいけない (二重計上になる)。
3. **subagent は別の窓。** `subagent.rs` が独立した `chat_once` ループを持つので、
   親ターンの数字には出てこない。

過去に実際に溢れた事故もこの 2 の形だった — `prompt.rs` の `SOURCE_BODY_KEYS` は、
同じチャンク本文が 1 つの tool メッセージに約 7 回入って
「最初の検索で num_ctx を溢れさせた」ため、AI に見せる射影から本文を落とした対策。

## 運ぶ経路と出す場所

SSE は `events.rs` の `json_event(type, fields)` 1 本で、
今出ている型は `token` / `thinking` / `assistant_text` / `tool_start` / `tool_result` /
`tool_error` / `status` / `todo` / `subagent_start` / `subagent_done` / `metadata` / `done`。
フロントは `AIChat.tsx` が `parsed.type` で分岐しているだけなので、型を 1 つ増やす分には
既存の分岐に足すだけで済む。ターン終了時だけでよければ `send_metadata_and_done` の
`metadata` にフィールドを 1 つ足す形でも届く (ただし tool ループ中は動かない)。

分母をモデル選択時点で知りたい場合は `/ai/status` の
`models.chat.available[]` (`provider.rs` の `chat_models_json`) に列を足す経路がある。
フロント側の型は `AIChat.tsx` の `ChatModelOption`。

表示位置の候補はヘッダー (`activeChatModel` のサブタイトルの隣) か入力欄まわり。
なお **llama.cpp 公式 UI に同じものが実装されている** —
`native-stack/native/llama.cpp/tools/ui/src/lib/components/app/chat/ChatForm/ChatFormContextGauge`。
`/props` の `n_ctx` を分母、usage を分子に使う同じ構造で、見た目の参考になる。

## 現状の欠け (まとめ)

- `AssistantReply` に usage を運ぶ口がない (両経路の合流点)
- `resolve_num_ctx` の結果が呼び出し元に返っていない
- `props_context_length()` は実装済みだが本番から未使用
- ホスト型 API の分母を持つ場所がない (`LlmModel` に列がない)
- SSE に usage を載せた型がない / フロントに表示がない
