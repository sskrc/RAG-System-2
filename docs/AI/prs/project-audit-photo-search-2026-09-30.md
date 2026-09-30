# 監査 段 13: 写真の検索と索引 (バックエンド) (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 13。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-19 (high)・PA-20 (high): チャットの photo_search が、検索語の無い検索で 0 件を返し、`people_match=all` で人物の条件を落とす

- PA-19: 検索語が無いとき (「佐藤さんの写真」「2024 年に千葉で撮った写真」。プロンプトは人物名を people に入れるよう指示している) も、ツールは 3 つの retriever を融合する `ranked_assets` を呼んでいた。空のクエリは画像のエンコーダには 400、字句索引には「当たり無し」なので、候補が無く、条件に合う写真が何千枚あっても「件数: 0」になった。ギャラリーの側は、検索語が無ければ SQL の経路 (`paged_sql_search`) に回していた。
- PA-20: `people_match=all` のとき、人物は `person_id_groups` (名前ごとのグループを全部満たす) にだけ入り、`person_ids` は空になる。ところが `SearchPhotosRequest` にその欄が無く、`base_query` も空に固定していたので、人物の AND 条件を付けると人物の条件が丸ごと消えた。

| 何を変えたか | どこ |
| --- | --- |
| `SearchPhotosRequest` に `person_id_groups` を足し、統合検索の `base_query` と古い検索 (`search_assets`) がそのまま `PhotoAssetQuery` に渡す | `api/photos/mod.rs`、`api/photos/search_unified.rs`、`api/photos/assets.rs` |
| 検索語の無い検索を `filtered_newest_first` (フィルタだけで新しい順、`paged_sql_search` の包み) にまとめ、ギャラリーの `run_page` とチャットのツールの両方がそれを使う | `api/photos/search_unified.rs`、`ai_chat/tools.rs` |
| ツールは `resolve_photo_people` のグループを `person_id_groups` に渡す | `ai_chat/tools.rs` |

### 確認

- `cargo test --lib` 711 件 (rebase 後の main の上で)、clippy 0 件。足したテスト 2 本:
  - ツール: 佐藤・鈴木・両方・誰もいない の 4 枚で、`people=[佐藤]` だけ (検索語なし) が 2 枚、`any` が 3 枚、`all` が両方の 1 枚を返す。前は 3 つとも 0 件だった。
  - 統合検索: 語彙索引で当たる 3 枚から、人物グループ 2 つを満たす 1 枚だけが残る (検索語あり)。検索語を外した `filtered_newest_first` も同じ 1 枚。
- dev の実機では見ていない。チャットのツールを呼ぶには会話を書くことになり、dev には人物が 1 人もいない (`photo_people` 0 行)。検索語の無いギャラリーの検索は前から同じ SQL の経路なので、見た目は変わらない。

## PA-309 (low): 人物名を含む写真検索で、キャプション・OCR の検索が元のクエリで引かれない

写真検索のキャプション・OCR の retriever (`rag_search_photo_files`) は、クエリに知っている人物の名前があると、search_rag のツールと同じ展開 (`person=<名前>` / `face=<key>` / `{face=<key>}` の行を足す) をしてから埋め込んでいた。写真のユニットにその文字列を含むものは無いので、ベクトルが言葉から離れるだけで、元のクエリだけの検索も無くなっていた。

| 何を変えたか | どこ |
| --- | --- |
| 写真の経路は人物名を展開せず、入力されたクエリのまま埋め込む。人物で絞るのは SQL の人物の条件 (チャットは PA-20 の `person_id_groups`、ギャラリーは人物のチップ) の役目。search_rag のツールの展開はそのまま | `ai_chat/rag_search.rs` |

### 確認

- `cargo test --lib` 711 件、clippy 0 件。
- この経路は埋め込みサーバーと Qdrant を呼ぶので単体テストは足していない (消したのは展開の呼び出し 1 つ)。dev には人物が 1 人もいないので、dev の検索は前と変わらない。
