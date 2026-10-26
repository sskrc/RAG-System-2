# AI バックエンドの節の説明文を消した (2026-10-26)

利用者に「この文言はいらない」と言われた 3 つを消した。

- 節の冒頭の `settings.aiBackends.lead` (「AI のサービスがどこで動いているかと、それぞれを何に使うかを決めます。…」)。
- 「どこで何が動いているか」の下の `rowsLead` (「1 行が 1 つのサービスです。…」)。
- グループの一覧の上の `group.rule` (「同じグループの行は同時に動きません。…クラウドの API は、ローカルと別のグループ (cloud) にします。」)。

`GroupOverview` は一覧 (`ul`) だけになったので、包みの `div` と `.overview` を消した。`AiBackendsSection.module.css` の `.lead` も消した。

## cloud というグループについて (調べたこと)

名前 `cloud` を特別に扱う分岐は、動いている間には無い。

- openai・anthropic の行でグループを書かなかったときの既定の名前 (`core/src/llm.rs` の `default_group`、`config.rs` の `DEFAULT_OPENAI_ENDPOINT_GROUP`)。
- 画面でサービスを openai・anthropic に変えたとき、グループが `gpu1` なら `cloud` に移して知らせる (`endpointRows.ts` の `changeService`)。
- 同時に動かさない判断はグループの名前の一致だけで決まる。チャットの 1 回は自分の行のグループを取り、同じグループのバッチを止める (`ai_chat/runtime.rs` の `chat_gpu_group`)。クラウドの行を `gpu1` に入れると、チャットのたびにローカルの `gpu1` のバッチが止まる。バッチの側は URL で公開の API かを見る (`stage_batch.rs` の `is_local`) ので、グループの名前に依らない。

## 試験

tsc・ESLint・vitest (`src/components/Config`・`src/locales`・`src/theme`) が通った。画面は撮っていない。
