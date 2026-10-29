# AI チャットの互換・移行のコードを消す (2026-10-29)

調査は chat-legacy-leftovers-2026-10-29.md。前の版のデータや要求を受けるためだけのコードを、
受け口ごと消す。dev のデータは壊してよい (確かめたところ、dev の行には今の値しか無かった)。

| # | 消すもの | 置き換え | 状態 |
| --- | --- | --- | --- |
| L1 | `drop_unknown_choices` | 知らない思考の値は、他の型の誤りと同じく行ごと「形が違う」で外す。試験はそれを確かめる形に | ✅ |
| L2 | 試験の入力の `chat_default`・`caption` | 消す。既定は先頭の行のまま (どの試験も先頭か 1 行だけに付いていた) | ✅ |
| L3 | `AI_MCP_SERVERS_JSON` の別名 | `AI_MCP_CONFIG_JSON` だけ。許可の一覧からも外す | ✅ |
| L4 | `ChatAttachment.data_url` | `data` だけ | ✅ |
| L5 | `chat_activity` の本文の省略 | 本文は必須 (`Json<ChatActivityRequest>`) | ✅ |
| L6 | ジョブの `id` | `job_id` だけ (サーバーと画面の両方) | ✅ |
| L7 | `virtual_path`・`file_uuid`・`name` | `path`・`uuid`・`filename` だけ | ✅ |
| L8 | inode 番号での引き直し | uuid だけ | ✅ |
| L9 | `img_src`・`thumbnail`・`label`・`url` | サーバーが直した名前だけ | ✅ |
| L10 | `messageHasTimelineThinking` | 保存した思考のカードはいつも出す (ライブの行は `thinking` を持たないので出ない) | ✅ |
| L11 | e2e の保存した会話のトレースの思考 | 思考は会話の `thinking` に。畳んだ行の場面は呼び出しを 1 つ足して「ツールを 3 回使いました」 | ✅ |
| L12 | 古い理由のコメント | 今の理由に書き換える | ✅ |

## 検証

- `cargo test --workspace --lib`: rag-core 438 件・fs 1540 件が通る。fs で落ちた 7 件は `code_sandbox` の実機実行で、
  全体と並べたときだけ落ち、単独では 19 件とも通る。
- `settings.generated.ts` は `thinking` の doc コメントを写しているので作り直した。
- フロント: `tsc --noEmit`・eslint・`vitest run src/components/AIChat` (220 件)。
- e2e `checks.mjs after chat`: `panels-per-conversation` は場面を直して通る。
  `give-back` は HEAD のビルドでも落ちることがある揺れ、`long-opens-and-follows-at-the-bottom` は HEAD でも落ちる既知のもの。
