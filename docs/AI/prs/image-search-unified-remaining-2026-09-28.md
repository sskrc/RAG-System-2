# 画像検索の統合の残り: 漏れた 8 項目と、段 7 の実機検証 (2026-09-28)

方針: [image-search-unified-remaining-2026-09-28.md](../plan/done/image-search-unified-remaining-2026-09-28.md)。元の計画は [image-search-unified-2026-09-20.md](../plan/done/image-search-unified-2026-09-20.md)。

## 入ったもの

| 項目 | 何を変えたか | どこ |
| --- | --- | --- |
| 段 7 の道具 | `POST /photos/search?debug=1` (管理者だけ) が、retriever ごとの足切り前の候補 (ino と点数)・`kept`・`min_score`・融合の重みと RRF の定数を `search_meta.debug` に返す。付けなければ応答は今までどおり | `api/photos/search_unified.rs` |
| 1-E | 起動ベンチに「画像検索の埋め込み」(`photo_embedding`) の行を足した。encode-text に 8 クエリを 1 回空打ちしてから 1 回測る。状態から読んだ次元が `photo_clip_v1` と違えば、行をエラーにする | `ai_chat/startup_benchmarks.rs`、ダッシュボードの 3 ファイル |
| 2-C | `Database::open` が `PRAGMA compile_options` に `ENABLE_FTS5` があるかを確かめ、無ければ `MissingFeature` で止める | `stores/db.rs` |
| 2-E | `/photos/summary` に `clip_pending` (ベクトルはあるが未公開の件数)。ライブラリ全体の数なので管理者にだけ返し、公開共有には出さない | `api/photos/assets.rs`、`stores/photo_store/search.rs` |
| 2-F | 検索語のベクトルを (モデル, クエリ) の鍵で 256 件まで持つ。ページを送るたびに ai-worker に取りに行かない | `common/photo_embedding.rs` |
| 2-H | 写真ベクトルの索引を `PhotoVectorIndex` trait にし、本番は Qdrant、テストはメモリ上の実装にした | `workers/photo_search_index_worker.rs` |
| 3-C | 逆ジオ解決で住所が書けたら、その地点の写真に Text ジョブを投げる (監査の PA-306)。そのために逆ジオの定期実行を、`ApiState` ができた後に `api/mod.rs` から起動するようにした | `api/photos/places.rs`、`api/mod.rs`、`main.rs` |
| 段 7 で見つけたもの | Nominatim が `state` を付けない日本の住所 (東京 23 区) は、`ISO3166-2-lvl4` の番号から都道府県名を引く | `api/photos/places.rs` |
| 段 7 で見つけたもの | SVG をラスタ化してから画像の解析に回す (サムネイルと同じ経路) | `workers/photo_index_worker.rs` |

テストは 3-F (3 文字の地名・別名付きの人物) と 4-D (字句索引だけで融合・ページング・種類の絞り込み) を足した。
4-D のために、融合から先 (SQL のフィルタと可視性) を `filter_in_fused_order` に切り出した。ネットワークに出ない部分だけで ranking を通せる。
写真の資産を入れるテスト用の手順は `api/test_support.rs` の `seed_photo_asset` にまとめた。

## 判断

- **retriever を比べる道具は API のデバッグ出力にした。** スクリプトで retriever を再実装すると、本物と足切りや並びがずれる。
- **RRF の重みは 1/1/1 のまま。** 36 通りを試して、一番良い組との差は写真 2 枚分だった。重みより、text の足切りの不具合 (PA-88) の方が効く。
- **`clip_pending` は管理者だけ。** 一般のユーザーに返すと、見えない資産の数が分かる。
- **ベンチの詳細は、成功したら実行結果で上書きする。** 種の詳細 (モデル名) は再利用の署名に入るので、そのまま残す。
- **東京の住所は、解決し直すしかない。** キャッシュに生の応答は残っていないので、dev では該当の 5 行を消して定期実行に解決し直させた。

## 確認

- `cargo test --lib` 534 件通過。フロントは `tsc` クリーン・eslint のエラー 0。
- dev で実機を確かめた (利用者の許可を得て、検索の POST・DB の該当行の削除・再起動をした)。
  - 起動ベンチ: 「画像検索の埋め込み」が operational。8 クエリで 16〜19 ms、`google/siglip2-base-patch16-256 · 768 dims`。
  - recall: 20 本のクエリで、融合の P@10 は 0.750、プールに対する recall@10 は 0.535。単独だと clip 0.510、text 0.340、lexical 0.580。
  - 東京: 5 地点が「東京都千代田区…」で解決し直され、6 枚の字句索引に「東京」が入った。「東京」の上位 10 件の東京の写真は 1 → 5 枚。
  - SVG: ベクトルが無かった 3 件のうち 2 件にベクトルが付いて公開された。
  - ページング (6 ページ、重複 0)、縮退の表示、ファイル名・機種名の検索を CDP で撮った。

## 残したもの

- 監査に足した: PA-310 (映像ストリームの無い webm)、PA-311 (キーフレームの抽出が dts の異常で失敗する長い webm)、PA-312 (ラスタ化に失敗する SVG)。
  どれも、作れないまま clip の子が再試行され続ける。
- PA-88 (text の足切りの並び順) の実測を、監査の本文に補足した。0.52 以上なのに打ち切られた候補は 437 件で、うち 63 件が正解だった。
- dev には登録済みの人物が 0 人なので、人物名での検索とチップは実データで見ていない。
