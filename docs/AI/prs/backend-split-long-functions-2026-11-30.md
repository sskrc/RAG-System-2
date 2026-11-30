# 長い関数を段ごとの関数に分ける (2026-11-30)

Issue #13 の S8 (最後の段)。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。振る舞いは変えていない。
分けるだけの段で、直しは混ぜていない。もとからある項目の名前も変えていない。

plan の S8 の行の 6 つの長い関数を、段落ごとに名前のある関数にした。元の関数は段を順に呼ぶ短い並びになる。
1 つの関数を 1 つのコミットにした (確かめてからコミットし、push してから次へ)。手は S2 (`run_tool`) と S4
(`search_units`・`search_units_boolean`) と同じ。

共通の決め:

- 段の関数は、元の関数と同じファイルの私的な `fn` にし、元の関数のすぐ後ろに呼ぶ順で並べた。各段の頭に `///` を付けた。
- 段の中の早い `return` は、段の戻りの値 (`bool`・`Option`) にして、元の `return` は呼ぶ側に残した。どの `return` がどの値に
  なったかは各節に書いた。
- 何度も出てくる塊 (失敗のログと要約の知らせの組ほか) は、段の中にそのまま置いた。1 つの関数にまとめるのは移動でなく
  直し (重複の除き) になり、同じ中身の段を 2 つ作ると `duplicate_functions::no_function_body_is_written_twice` に当たる。
- 行の数は宣言から閉じの `}` まで (`///` は数えない)。元の数も同じ数え方で、plan の数と合う。

確かめ方 (どの関数も同じ):

- `fn|struct|enum|const|static|type|trait|mod` の名前: 元のファイルの名前は全部残り、増えたのは段の関数だけ。
- 文の突き合わせ: 左右の空白を除き、空行を除いた行の多重集合を、元の関数と「新しい関数 + 段の関数」で比べる
  (コードとコメントを分けて)。差は各節に全部書いた。コメントの行の差は、どの関数でも無い (移っただけ)。
- 関数と段の関数の外の行 (空行を除く) は、元のファイルと 1 行も違わない。
- `cargo clippy --workspace --all-targets -- -D warnings` と、触ったクレートの試験 (下)。

## 1. `workers/rag_index_worker/ingestion.rs` の `finalize_units`

328 行が 32 行になった。4 つの道 (画像・文書・歌・録画) が合流した後の、埋め込み・点の作り・Qdrant への書き込み・要約の知らせ。

| 段の関数 | 行 | 元の段落 |
| --- | --- | --- |
| `skip_empty_file` | 35 | 単位が 0 個: 古い点を消し、`SKIPPED` と空の完了を知らせる |
| `add_name_unit` | 14 | ファイルの名前を持つ単位 (`metadata`) が無ければ頭に足す |
| `unit_types_of` | 7 | 単位の種類ごとの数 (`EMBED` と `COMPLETE` のログの値) |
| `announce_embedding` | 42 | `generating` の知らせと `EMBED` のログ |
| `embed_units` | 85 | 埋め込みの入力を作って埋め込み、数の食い違いを確かめる |
| `unit_points` | 28 | 点 (`id`・`vector`・`payload`) を作る |
| `drop_if_file_was_deleted` | 35 | 書く前にファイルが消えていないかを確かめ、消えていれば点を消す |
| `upsert_unit_points` | 72 | `UPSERT`・`replace_file_points`・`UPSERT_DONE` |
| `write_unit_words` | 17 | 字句の検索の言葉 (`write_lexical`) |
| `final_summary_of` | 18 | ファイルの要約 (単位の要約をつなぐ、無ければ頭の 500 字、それも無ければ `Indexed.`) |
| `report_completed` | 46 | `completed` の知らせと `COMPLETE` のログ |

`return` の行き先:

- 単位が 0 個の `return true` は、呼ぶ側の `if units.is_empty() { skip_empty_file(…).await; return true; }` に残した。
- 埋め込みの 3 つの `return false` (場所を待つ・失敗・数の食い違い) は `embed_units` の `return None` にし、呼ぶ側が
  `let Some(embeddings) = … else { return false; };`。
- ファイルが消えていたときの `return true` は `drop_if_file_was_deleted` の `true` にし、呼ぶ側が `return true`。
- 書き込みと字句の失敗の `return false` は、`upsert_unit_points`・`write_unit_words` の `false` にし、呼ぶ側が `return false`。

段の関数は `IngestionContext` を `ctx` で受け、元の関数の頭にあった分解 (`let IngestionContext { … } = *ctx;`) を、使う欄だけで
各段の頭に写した (S2 の束縛の写しと同じ)。`&str` が並ぶ欄をばらばらの引数にすると、構造体の `///` が言う入れ替えの
誤りを招くため。埋め込みの待ちの腕は `ctx.waits_for_room` を元のまま読む。

呼ぶ順と `await` の順は変わらない。`embedding_inputs` の組み立ては、前も後も `EMBED` のログの後、`embed_texts` の直前。
`now` (点の時刻) は、前も後も数の確かめの後、`resolve_virtual_metadata` の前に取る。

元の関数の段落のうち、字句の言葉の書き込み (5 行) は呼ぶ側に残してもよい大きさだが、`ctx` の分解を呼ぶ側に残さずに済むよう
段にした。残したものは無い。

文の突き合わせで、移動でない差は次のものだけだった。ロジックの文の増減は無い。

- 段の関数の宣言・引数・戻りの型・`}`、呼ぶ行、段の最後の値 (`Some(embeddings)`・`points`・`unit_types`・`final_summary`・
  `true`・`false`)、`return false` を `return None` にした 3 か所 (上)。
- 元の関数の頭の分解 1 つを、段ごとの分解 7 つ (`let IngestionContext { … } = *ctx;`) にした。呼ぶ側には分解が無い。
- 受け取りを借用にしたための `&` の外し: `for unit in &units` → `for unit in units`、`replace_file_points(file_uuid, &points)` →
  `(file_uuid, points)`、`write_lexical(backend, file_uuid, &units)` → `(…, units)`、`trim_for_payload(&final_summary, 1000)` →
  `trim_for_payload(final_summary, 1000)` (受け取りが `&str` で、clippy の `needless_borrow`)。
  `serde_json::to_string(&unit_types)` は `unit_types` が `&BTreeMap` になったので `&&BTreeMap` を渡すが、同じ文字になる
  (clippy も通る) ので字を変えていない。

番人: 関数の名前 `finalize_units` を読む走査は無い (呼ぶのは `process_ingestion` と試験 `window_wait_tests` の `index_a_file`)。
段の関数の名前 11 個は、クレートのほかのどこにも無い (fs・core・contract・chat で数えて 0。初めの名前 `upsert_points` は
ほかにあったので `upsert_unit_points` にした)。このファイルに環境変数の読みも `println!`・`eprintln!` も無い。
`core/src/http.rs` の AI のクライアントの表は `rag_index_worker/mod.rs` などの道で、このファイルは名指さない。

確かめたこと:

- 名前: 元の名前は全部残り、増えたのは段の関数 11 個だけ。関数の外の行は元と同じ。
- clippy: 0 件 (初めは `trim_for_payload(&final_summary, …)` が `needless_borrow` で 1 件。上のとおり `&` を外した)。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。分ける前と同じ数。`finalize_units` を
  直に呼ぶ `window_wait_tests` の 5 件 (窓を待つ・キューへ返す・失敗にする・トークンを断られる・止める) も通る。
