# RAG 検索に dense スコアの下限を入れた (2026-10-13)

調査: [rag-score-threshold-2026-10-13.md](../research/done/rag-score-threshold-2026-10-13.md)。残り: [rag-score-threshold-remaining-2026-10-13.md](../research/done/rag-score-threshold-remaining-2026-10-13.md)。

## 直したこと

Qdrant に `score_threshold` が無く、コーパスに答えの無い問い合わせでも常に `limit` 件の無関係な単位が返っていた。
`score_dense_hits` ([rag_search.rs](../../../apps/backend-rs/src/ai_chat/rag_search.rs)) で、**ベクトルだけが見つけた hit** (字句の重なりが 0 で `match_reason` が `vector`) のうち、dense スコアが下限より低いものを落とす。
字句で当たる hit (ファイル名・パス・OCR・キャプション・本文に語が重なる) は、dense が低くても残す。

- 下限は既定 **0.50**。`RAG_SEARCH_MIN_DENSE_SCORE` で変える (0 で無効)。表は `async-setup.sh` の settings_table と `docs/settings-reference.toml` に 1 行ずつ。
- 0.50 の根拠は調査の実測 (dev の bge-m3・5,033 単位)。関係の無い 30 本の問い合わせの雑音 (20 件中の残り) は 0.40 で 17.2 件、0.50 で 2.4 件。LLM が言い換えた質問 105 本の当たりは、0.40 と 0.50 で同じ 84%、0.52 で 82%、0.55 で 75%。当たりを失わない最も高い下限が 0.50。
- 写真検索の `PHOTO_SEARCH_TEXT_MIN_SCORE` (0.52) は別に掛かったまま。0.52 は 0.50 より高いので、写真側の結果は変わらない。
- 掛け方は `below_dense_floor` 1 か所。`score_dense_hits` に `min_dense_score` の引数を足した (本番は `search_units` が env から読んで渡す)。

## 効かないもの (調査に書いた)

当たりの問い合わせでも関係の無い文書が 20 件中 14 件残る。下限が消すのは「答えの無い問い合わせの雑音」だけで、当たりに混ざる外れではない。後者はリランカ (残りの文書)。

## 検査

- 単体テスト 2 本: `dense_floor_drops_only_hits_the_vector_alone_found` (境界・字句・0 で無効)・`a_low_cosine_unit_is_kept_only_when_a_query_word_is_in_it` (cosine 0.40 の単位は語が重なれば残り、重ならなければ落ち、床 0 なら残る)。`cargo test --lib ai_chat::rag_search` は 10 件通った (dev のコンテナ)。
- `cargo clippy --lib --tests` は rag_search.rs に警告なし。`scripts/check-settings-registry.sh` は通り、`async-setup.sh settings --toml` と `docs/settings-reference.toml` は一致。
- **dev の rag-backend は再構築も再起動もしていない** (作業ツリーに他のセッションの未コミットの変更があり、それを一緒に dev へ入れないため)。実際の `search_rag` での確かめは、次のデプロイの後: コーパスに無い話題を聞いて「該当なし」になること、文書の本文の語を含む質問が従来どおり当たること。
