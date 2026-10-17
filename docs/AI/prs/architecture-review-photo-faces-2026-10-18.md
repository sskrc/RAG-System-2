# 「有効な顔」を表の生成列 1 つにした (段 P1、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 P1 (AR-70)。前の段: `architecture-review-ai-services-2026-10-18.md`。

顔がどのクラスタに属するか、数に入れるかには、1 か所の定義が無かった。

- SQL の文字列: `COALESCE(manual_cluster_id, cluster_id)` が 31 か所と DDL に 4 か所、`manual_status NOT IN ('not_a_face','ignored')` が 17 か所。
- Rust: 同じ判定を文字列の比較で 5 か所 (写真のイベント 3・写真のインデックス 1・共有 1)。
- フロント: 2 か所。

manual_status に値を 1 つ足すと、50 か所以上を直す必要があった。式の索引に当たるかは式が一字一句同じかで決まり、書き方の揺れがそのまま性能の差になった。

## 変えたこと

- `photo_asset_faces` に生成列を 2 つ足した。
  - `effective_cluster_id` = `COALESCE(manual_cluster_id, cluster_id)`
  - `counted` = `manual_status NOT IN ('not_a_face', 'ignored')`
  - 索引 `idx_photo_asset_faces_effective_cluster` は、式でなく `effective_cluster_id` に張る。
  - 顔を消したときに数え直すトリガーも、2 つの列を読む。
- SQL の文字列の写し (クラスタ・人物・写真の絞り込み・共有・FTS の材料・数え直し) は、全部 2 つの列を読むようにした。
- Rust に `ManualStatus` の列挙型を置いた (`none`・`moved`・`confirmed`・`ignored`・`not_a_face`)。
  - `counted()` が Rust の定義。SQL の生成列と同じことを、全部の値で試験が確かめる。
  - 顔の記録 (`PhotoAssetFace`) は `manual_status: ManualStatus` と `counted` (表の生成列から読む) を持つ。API も `counted` を返す。
  - `set_face_manual_status` は文字列でなく `ManualStatus` を受ける。
- 写真のイベントと写真のインデックスが別々に持っていた「写真の顔が触れる人物とクラスタ」の写しは、`PhotoStore::face_scope_ids` の 1 つにした。
  - `effective_cluster_id.or(cluster_id)` は、生成列がもう両方を見ているので外した。
- 文字列の比較 (イベント・共有) は `face.counted` を読む。
- フロント (プレビューの情報の面と、顔の操作の同じ人物の顔) は、`manual_status` を比べず `counted` を読む。
- 番人の試験を置いた。本番のコードに式の写し (`COALESCE(manual_cluster_id`・`NOT IN ('not_a_face'`・文字列の比較) があると落ちる。スキーマの式は生成列の 1 つだけ。

方針にあったビュー `photo_effective_faces` は置かなかった。「数える顔」は `counted` の列そのもので、`WHERE f.counted` と書けば足りる。ビューを置いても、読む所が無い。

## 確かめたこと

- 全体の試験 (Rust 1574 件、フロント 1815 件)・clippy・tsc・eslint が通った。
  - 足した試験:
    - 全部の `ManualStatus` の顔を入れる。表の `counted` が `ManualStatus::counted` と同じになり、`effective_cluster_id` は手で移した顔だけ移した先になる。
    - 式の写しの番人。
  - 顔の訂正・人物の移動・クラスタの数え直し・解析し直しても手の訂正が残る試験は、型を変えてそのまま通る。
- dev: スキーマが変わったので、DB を新しいスキーマで作り直した。行は全部写した (外部キーの問題 0、integrity ok)。前の DB は `metadata.db.bak-p1-2026-10-18`。
  - 372 の顔の `counted` は全部 1、`effective_cluster_id` で 372 がクラスタに結び付いた。
  - 写真の詳細の API が、顔ごとに `manual_status` と `counted` を返した。
  - 顔 1 つを「顔ではない」にした: クラスタの数が 2 から 1 になり、その顔の `counted` は false になった。
  - 人物 1 の写真の検索は 10 枚 (人物の一覧の数と同じ)、クラスタ 13 の検索は 19 枚 (クラスタの数と同じ)。
