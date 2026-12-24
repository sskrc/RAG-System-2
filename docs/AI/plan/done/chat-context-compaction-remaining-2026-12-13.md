# 会話の要約: 残り (2026-12-13)

元の方針は `chat-context-compaction-2026-12-13.md` (plan、done)。実装の記録は同じ名前の prs。dev には入っていて、
ここは demo・lan に入れるときの段だけ。

1 件済んで検証が通るごとに ✅ を付ける (先書きしない)。

| # | 中身 | 状態 |
| --- | --- | --- |
| R1 | demo (`rag-system-demo`) を入れ直すとき: 先に DB (`/srv/rag-data/metadata/metadata.db`) に `metadata.sql` の `CREATE TABLE ai_chat_compactions` をそのまま当てる。古いバイナリはこの表があると起動を拒むので、入れ直しの直前に当てる | ✅ 12-24 (`dev-demo-lan-update-2026-12-24.md`) |
| R2 | lan (`rag-system-lan`) も同じ | ✅ 12-24 |

会話での確かめは user-actions の U59。
