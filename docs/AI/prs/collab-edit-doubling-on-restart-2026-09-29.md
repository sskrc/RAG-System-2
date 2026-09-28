# バックエンドの再起動で共同編集の本文が 2 倍になるのを直す (2026-09-29)

方針: [collab-edit-doubling-on-restart-2026-09-29.md](../plan/done/collab-edit-doubling-on-restart-2026-09-29.md)。

## 入ったもの

| 何を変えたか | どこ |
| --- | --- |
| `CollabSession` が作られたときに `session_id` を振り、スナップショットに載せる | `api/editor_collab.rs` |
| `session_id` が変わったスナップショットでは、`adoptServerDocument` で自分の要素を消してサーバーの系統に乗り換え、見えていた本文を 1 回の編集で載せ直す。Undo の履歴は捨てる | `Viewers/Code/collabSession.ts` |
| 載せ直しの差は `plainTextSplice` (共通の先頭と末尾の間だけ。サロゲートペアを割らない) | `Viewers/Code/collabSession.ts` |

テストはサーバー 1 本 (同じセッションは同じ id、作り直せば別の id)、クライアント 5 本 (`collabLineage.test.ts`: 素の合流が 2 倍になること、乗り換えで両側とも 2 倍にならないこと、未保存の編集が 2 台のクライアントを通しても 1 回だけ残ること、差の取り方) を足した。

## 確認

- `cargo test --lib` の `editor_collab` 6 件、vitest の該当 5 件が通過。tsc のエラー 0、eslint のエラー 0。
- dev で、ヘッドレス Chrome で `message.txt` をエディタで開き、`rag-backend` を再起動した (GET 以外の要求は CDP で止め、保存は起きない)。
  | 段階 | 本文 |
  | --- | --- |
  | 開いたとき | 8,713 文字 |
  | 再起動 1 回目の後 | 8,713 文字、同じ本文 (直す前は 17,426 文字) |
  | 先頭に 8 文字を打ち、保存せずに再起動 2 回目の後 | 8,721 文字、打った文字は 1 回だけ |
  | 打った文字を消した後 | 8,713 文字、開いたときと同じ |
- ディスクの `message.txt` は 15,175 バイト・更新時刻とも変わらなかった。
