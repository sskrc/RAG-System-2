# dev・demo・lan を最新にした (2026-12-24)

利用者の指示 (12-24): 「dev lan demoも新しく」。3 つとも `9b0b85e9` にした。

| | 前 | 所要 (どれも 1 回で通った) |
| --- | --- | --- |
| dev | `203b3a93` の後の作業ツリーのビルド | `--dev` のインストーラで 6 分 17 秒 |
| lan | `dd5429ff` (12-07) | 5 分 37 秒 |
| demo | `5bfc598e` (12-12) | 5 分 33 秒 |

## DB

demo と lan に足りなかったのは表 `ai_chat_compactions` の 1 つだけ (`chat-context-compaction-remaining-2026-12-13.md` の R1・R2)。
古いバックエンドが DB の形を見るのは起動のときだけなので、インストーラがコンテナを起動し直し、古いバックエンドが動き出した後、ビルドの間に表を足した。
これで、新しいバイナリに替わるまで古い側が動き続け、起動を断られて止まる時間が無い (12-07 は先に変えたので約 25 分止まった)。
足す前に `metadata.db.bak-align-2026-12-24` に控えた。足した後、定義の違いは 0、`foreign_key_check` は空、`integrity_check` は ok、会話は demo 6 件・lan 0 件のまま。

## 確かめたこと

- 3 つとも `rag-backend`・`rag-index-worker`・`caddy` が active、再起動 0 回、起動の後の ERROR は無い。始める前に、走っているターンが 0 件なのを見た。
- demo の公開の入口で、版が `9b0b85e9` (dirty なし)、`/api/fs/tasks/failed` が 200、`/api/fs/logs` の `before_id` がより古い行を返す。
- 12-07 に起きた `lxc exec` の切断は起きなかった。空きの最小は dev 11 GB・lan 6 GB・demo 7 GB。ほかのコンテナは止めていない。
- dev と lan はログインがあるので、画面は見ていない (U90)。
