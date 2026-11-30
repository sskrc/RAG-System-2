# `search/rag.rs` を分け、長い検索の関数を段ごとに分ける (2026-11-30)

Issue #13 の S4。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。振る舞いは変えていない。
分けるだけの段で、直しは混ぜていない。もとからある項目の名前も変えていない。

## 変えたこと

2,371 行の `src/search/rag.rs` を `src/search/rag/` にした。手は 2 回に分けた。1 回目は行の範囲で片に切り出すだけで、
関数の中は触っていない。2 回目で、長い 2 つの関数 (`search_units`・`search_units_boolean`) を段ごとの関数に分けた。

### ファイル

| ファイル | 行 | 中身 |
| --- | --- | --- |
| `mod.rs` | 70 | `//!`・import (途中にあった `use crate::common::env::env_usize;` を頭に上げた)・`RagSearchResult`・`ProjectionCache` の型・片の宣言・名前の再輸出・試験の宣言 |
| `photo.rs` | 191 | 写真の検索の入口: `PHOTO_MODALITIES`・`photo_modalities_for`・`rag_search_photo_scored_uuids`・`rag_search_photo_files`・`PHOTO_PAYLOAD_FIELDS`・`photo_query_profile` |
| `units.rs` | 395 | 普通の検索: `search_units` と、その段の関数 7 つ (下)・`empty_search_result` |
| `boolean.rs` | 454 | 論理式の検索: `search_units_boolean` と、その段の関数 10 個 (下)・`boolean_candidate_limit`・`boolean_file_rank_key` |
| `retrieve.rs` | 149 | 候補を見つける側: `embed_queries`・`lexical_hits`・`is_near_duplicate_embedding`・`search_prefilter`・`qdrant_query_points` |
| `projection.rs` | 69 | 投影のキャッシュ: `new_projection_cache`・`resolve_current_projection_cached`・`point_id_matches_payload`・`resolve_current_projection` |
| `scoring.rs` | 416 | 点の付け方: `below_dense_floor`・`score_dense_hits`・`build_source`・`VariantTokens`・`LexicalPayload`・`lexical_score` (試験用)・`tokenize_query`・`unit_search_weight`・`localized_search_role_label`・`IfEmptyThen` |
| `profile.rs` | 196 | 問いの読み: `build_query_profile`・`build_search_variants`・`looks_like_filename`・`is_smalltalk` |
| `results.rs` | 257 | 答えの形: `group_sources_by_file`・`build_rag_review_targets`・`context_block`・`source_text_for_context`・`append_unique_array_value`・`string_set`・`contains_str`・`group_rank_key` |
| `values.rs` | 49 | 値の読み: `field_string`・`value_f64`・`value_usize`・`round4`・`dedupe_strings` |
| `tests.rs` | 95 | 元の `mod tests { … }` の中身 (字下げを 4 つ減らした) |
| `index_freshness_tests.rs` | 283 | 元の `mod index_freshness_tests { … }` の中身 (同じ) |

plan の分け方の欄 (普通の検索と論理式の検索・RRF の統合・投影のキャッシュ) のうち、**RRF の統合という別の段はコードに無かった**。
いちばん近いのは、論理式の検索が問いごとの結果のファイルを合わせるときに足す逆順位 (`reciprocal_rank`) で、
これは `search_units_boolean` の中の 1 段 (`boolean_file_scores`) なので `boolean.rs` に置いた
(写真の検索の 3 つの検索器の RRF は `search/photos.rs` にあり、この段では触っていない)。
plan の 3 つに、コードにある群として、写真の入口・候補を見つける側・点の付け方・問いの読み・答えの形・値の読みを足した。

形の決め:

- **私的な項目を片の間で使うものは `pub(super)` にした。** 見える範囲は元の `search::rag` とその子で、広げてはいない。
  `embed_queries`・`lexical_hits`・`is_near_duplicate_embedding`・`search_prefilter`・`qdrant_query_points`・
  `resolve_current_projection_cached`・`point_id_matches_payload`・`below_dense_floor`・`score_dense_hits`・`VariantTokens`
  (と `new`)・`LexicalPayload` (と `from_payload`・`match_reason`・`score`)・`lexical_score`・`unit_search_weight`・
  `build_search_variants`・`group_sources_by_file`・`context_block`・`source_text_for_context`・
  `field_string`・`value_f64`・`value_usize`・`round4`・`boolean_candidate_limit`・`PHOTO_PAYLOAD_FIELDS`・`photo_query_profile`。
  フィールドは私的なまま (`VariantTokens` と `LexicalPayload` は、使う `score_dense_hits` と同じ `scoring.rs` に置いた)。
  広げる数を減らすため、使い手が 1 つの片にしかない私的な項目はその片に置いた (`IfEmptyThen` は `scoring.rs`、
  `append_unique_array_value`・`string_set`・`contains_str`・`group_rank_key` は `results.rs`、`boolean_file_rank_key` は `boolean.rs`)。
- **`mod.rs` の引き上げ。** ほかの場所が `search::rag::…` で呼ぶ `pub` の項目 (`search_units`・`search_units_boolean`・
  `build_query_profile`・`new_projection_cache`・`build_rag_review_targets`・`dedupe_strings`・`photo_modalities_for`・
  `rag_search_photo_scored_uuids`) は、元の道のまま `pub use 片::{…};` で名指しで出した。`PHOTO_MODALITIES` と
  `rag_search_photo_files` も `pub` だが、使うのは `photo.rs` の中だけで、出すと clippy が使われていない import として落とす
  (`search` はクレートの私的なモジュールなので、`pub use` も使われなければ数えられる)。この 2 つは出していない
  (`photo` の中では `pub` のまま)。
  `pub(super)` の項目をほかの片が本番のコードで使う片 (`profile`・`projection`・`results`・`retrieve`・`scoring`・`values`) は、
  私的なグロブ (`use scoring::*;` ほか) で引き上げた。`pub(super)` の項目を試験だけが使う片 (`boolean` の
  `boolean_candidate_limit`、`photo` の `PHOTO_PAYLOAD_FIELDS`・`photo_query_profile`) は、グロブにすると試験でない
  ビルドで使われない import になる (clippy の `-D warnings` で落ちる) ので、`#[cfg(test)] use 片::{…};` と名指しにした。
  `units` は `pub` の 1 つだけなので、グロブは置いていない。
- **試験の道は変わらない。** 試験の 2 つのモジュールはファイルにし、`mod.rs` で `#[cfg(test)]` を `mod tests;`・
  `mod index_freshness_tests;` の真上の行に置いた (`source_scan` の `only_for_tests` がこの形で試験のファイルを外す)。
  試験の名前は `search::rag::tests::*` (5 件)・`search::rag::index_freshness_tests::*` (5 件) のまま。
  字下げを 4 つ減らした中に、複数行にまたがる文字列は無い。

### 長い 2 つの関数

段の関数は呼ぶ関数と同じ片の私的な `fn` で、呼ぶ順に並べた。各段の頭に `///` を付けた。早い `return` (変種が空のときの
`empty_search_result`、論理式の問いが 0 個・1 個のときの `search_units`) と、2 段にまたがる `payload_fields` の 2 つの束縛
(2 つ目が 1 つ目を借りる) は呼ぶ側に残した。段の間で共有する可変の値 (`variant_errors`・`dense_hits`) は `&mut` で渡し、
`variant_errors` に積む順 (埋め込み → Qdrant → 字句) は変わらない。`search_prefilter` と `configured_text(…)` は前と同じく
埋め込みの `await` の後、`env_usize` は点付けの後に読む。`HashMap` の並び (同点の順) もそのまま。

`search_units` (257 行) は 138 行になった (宣言から閉じの `}` まで。元の数も同じ数え方)。残りの大半は `stats` の `json!` (16 個の値) と、呼ぶ段の引数の行。

| 段の関数 | 行 | 元の段落 |
| --- | --- | --- |
| `search_variants_of` | 19 | 変種を作る (`search_variants`・`normalized_query`・`dedupe_strings`) |
| `embed_variants` | 13 | 全部の変種の埋め込みを 1 回で (失敗は `variant_errors`) |
| `query_dense_hits` | 47 | 変種ごとの Qdrant (同じ問いの変種は飛ばす)。`result_count`・`skipped_variants`・`searched_embeddings` はこの中で作り、数と一緒に返す |
| `add_lexical_hits` | 28 | 字句の候補を `dense_hits` に足す。足した数を返す |
| `score_candidates` | 31 | `score_dense_hits` を `spawn_blocking` で。`?` は呼ぶ側 |
| `max_units_per_file_of` | 18 | ファイルあたりの単位の上限 |
| `select_unit_contexts` | 47 | 候補から文脈と出典を選ぶ |

`search_units_boolean` (352 行) は 69 行になった。

| 段の関数 | 行 | 元の段落 |
| --- | --- | --- |
| `boolean_sub_searches` | 36 | 問いごとの `search_units` (`candidate_top_k`・`candidate_limit` もこの中)。`?` は呼ぶ側に伝わる |
| `boolean_file_sets` | 12 | 問いごとに見つかったファイルの集合 |
| `boolean_eligible_uuids` | 15 | AND (`all`) は積、OR は和 |
| `boolean_file_scores` | 54 | ファイルごとの点 (見つけた問い・関連度の和と最大・逆順位の和) |
| `boolean_ranked_files` | 21 | 並べて `top_k` に切り、順位の表を作る |
| `boolean_source_map` | 57 | 出典を `source_key` ごとに 1 つに (関連度の高い方、見つけた問いは全部) |
| `boolean_sources_by_file` | 22 | ファイルごとの出典を関連度の順に |
| `boolean_selected_sources` | 64 | ファイルごとのいちばんの出典と文脈 |
| `boolean_ordered_files` | 31 | 出典をファイルにまとめ、順位の順に並べ直す |
| `boolean_variant_errors` | 22 | 問いごとの `variant_errors` に問いを付ける |

文の突き合わせ (左右の空白を除き、空行とコメントを除いた行の多重集合を、元の関数と「新しい関数 + 段の関数」で比べたもの) の差は、
次のものだけだった。ロジックの文の増減は無い。

- 段の関数の宣言・引数・戻りの型・`}`、呼ぶ行 (`let … = 段(…)` と引数の行・`.await`)、最後に返す値 (`(contexts, sources)`・`lexical_count` ほか)。
- 受け取りを借用にしたための `&` の外し: `&search_variants` → `search_variants`、`&candidates` → `candidates`、
  `&ranked_files` → `ranked_files` (2 か所)、`&normalized_queries` → `normalized_queries`、`&selected_sources` → `selected_sources`、
  `&dense_hits` → `dense_hits` (`&mut Vec` からの借用)、`payload_fields.as_deref()` → `payload_fields` (呼ぶ側で `as_deref()` 済み)。
- `text_profile.same_query` を引数 `same_query` に、`let min_dense_score = text_profile.rag_dense_floor;` を引数に。
- `score_candidates` で `query_kind.clone()` → `query_kind.to_string()`、`search_variants.clone()` → `search_variants.to_vec()`
  (受け取りが `&str`・`&[String]` なので。`spawn_blocking` に渡す持ちものの写しで、同じ値)。`.map_err(…)?` の `?` を呼ぶ側へ。
- 返すだけの `let x = 式;` を式そのものに (clippy の `let_and_return` のため): `embed_variants` の `match`、`boolean_file_sets`・
  `boolean_eligible_uuids`・`boolean_variant_errors`。
- `let dense_query_count = searched_embeddings.len();` を `query_dense_hits` の戻りの値に。

## 名前を名指す番人と道

道を直した番人は無かった。番人に合わせて置き場所を決めたものが 1 つある:

- `common::deployment::tests::each_variable_is_read_in_one_file` (環境変数を読むのは 1 つのファイルだけ) は、ファイルの単位で数える。
  元の `rag.rs` は `AI_INDEX_MAX_UNITS_PER_FILE` を 2 か所 (`search_units` の上限と `empty_search_result` の `stats`) で読んでいた。
  初めは `empty_search_result` を答えの形として `results.rs` に置き、この番人が 1 件落ちた (`results.rs` と `units.rs`)。
  `empty_search_result` を呼ぶのは `search_units` だけなので `units.rs` に移し、2 か所を同じファイルに戻した (私的なまま。
  理由は関数の `///` に書いた)。番人は変えていない。

確かめたもの:

- `rag.rs`・`search/rag` を書いているのは `docs/AI/` の済んだ記録 (当時の記録なので触っていない) と plan の S4 の行だけ。
  コード・`docs/` のほか・スクリプト・画面 (`apps/frontend-web/src`・`e2e`。S3 の取りこぼしは画面の試験がバックエンドのソースを読んでいた) には無い。
- `include_str!` で `rag.rs` を読むもの、ファイルの名前で外す・許す走査 (`rel.ends_with(…)` ほか) に `search/rag` の道は無い。
- ソースを読む番人 (`layering`・`duplicate_functions`・`embedding_profile` の `fn cosine` ほか) は `source_scan::rust_sources` と
  `production_lines` で中身を読むだけで、ファイルの名前に頼らない。`production_lines` は `#[cfg(test)]` の項目だけを飛ばす。
- `duplicate_functions::no_function_body_is_written_twice` (80 文字以上の同じ中身の関数): 2 度出てくる小さい塊
  (`matched_queries` に問いを足す塊、`source_key` の代わりの `format!`) は段の関数に切り出していない。
- 段の関数の名前 17 個は、クレートのほかのどこにも無い (fs・core・contract・chat で数えて 0)。呼び出しの名前で当たる番人
  (`fsops` の `the_tree_changes_only_through_file_ops` ほか) の形にも当たらない。

## 確かめたこと

- `fn|struct|enum|const|static|type|trait|impl|mod` の名前: 元の 70 種は全部残った。1 回目の後に増えたのは片と試験の `mod` 9 個
  (`mod tests`・`mod index_freshness_tests` は元にもある) だけ。2 回目で段の関数 17 個が増えた (96 種)。
- 1 回目の後の行の多重集合 (左右の空白を除き、空行を除いたもの) の差は、`mod` と `use` の行、`pub(super)`、片の頭の `//!`、
  `mod.rs` の注釈、`#[cfg(test)]` 2 行、試験のモジュールの閉じの `}` 2 つだけ。
- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。S1〜S3 の記録と同じ数。
  `search::rag` の試験 10 件 (`tests` 5・`index_freshness_tests` 5) は、名前も分ける前と同じで、全部通る。
  1 回目の全体の回では、上の `each_variable_is_read_in_one_file` が 1 件落ち (1,642 件が通った)、置き場所を直して流し直した。
