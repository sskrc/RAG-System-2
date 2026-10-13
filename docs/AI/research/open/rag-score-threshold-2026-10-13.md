# しきい値の調整余地 (score_threshold) (8)

RAG の検索のしきい値。実データと利用者の判定が要るので、エージェントだけでは進めない。

2026-10-13 に、常設の残課題表 remaining.md を廃止してこの文書に移した (本文は移しただけで、書き換えていない)。remaining.md の項目番号は、それまでのコードのコメントと過去の文書が指していた番号で、[docs/AI/README.md](../../README.md) の「remaining.md の廃止」に対応を書いた。

---

既定値の複製 (前半) は 2026-10-05 に片付けた: `bootstrap/setup.rs` は `AppConfig::default()` から読み、
TS の `types/config.ts` と async-setup.sh の設定表は `common/app_config.rs` のテストが突き合わせる。

**残り (実データと利用者の判定が要る)**:

- Qdrant に `score_threshold` が無く常に `limit` 件返る (`grep -rn score_threshold` が 0 件)。
  加点 ([`"filename" => 0.18` など](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1103)) は
  手調整の定数で dense_score 0〜1 の中では大きい。閾値と軽量 cross-encoder リランカの検討余地。
  実データで効果を測らないと閾値は決められない。
- 2026-10-05: 判定済みのクエリ集 (どの文書が当たりか) は、利用者の文書と探す目的を知らないと作れないので、
  エージェントだけでは進めない ([research-open-backlog-remaining-2026-10-05.md](../../plan/done/research-open-backlog-remaining-2026-10-05.md) の「決めたこと」)。
