# 顔のクラスタの数を導出にし、主クラスタを 1 表現に、照合を代表の顔にした (段 P7、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 P7 (AR-77)。前の段: `architecture-review-photo-reconcile-2026-10-18.md`。

顔のクラスタには、保存した値が 3 つあった。どれも、書く側が揃え続けないとずれる。

- 数と代表の顔 (`face_count`・`representative_face_id`・`representative_asset_id`)。
  - 顔を動かす書き込みが、10 か所で `recalculate_face_cluster` を呼んでいた。顔の削除はトリガーが数え直した。
  - 一覧の SQL と、管理者以外の表示 (`people_as_seen_by`・`clusters_as_seen_by`) は、どのみち数え直していた。保存した値を読むのは、管理者の全体の表示だけだった。
- 主クラスタ。`photo_people.primary_cluster_id` と `photo_person_clusters.relation='primary'` の 2 つで表し、`repair_people_primary_clusters` で揃え直していた。
- 照合の埋め込み。`photo_face_clusters.embedding` は、クラスタを作った最初の顔のもので、更新する文が無かった。
  - 手で移しても分けても確かめても、次に来る顔の照合は変わらない。
  - 同じ人の統合を何度も繰り返すことになりうる。

## 変えたこと

### 数と代表の顔

- ビュー `photo_face_cluster_stats` で導く。数えるのは `counted` の顔 (段 P1 の生成列) だけ。
  - 欄は、顔の数・写真の数・代表の顔とその写真。代表は、数える顔のうちいちばん確かなもの。
- `photo_face_clusters` から、数・代表・埋め込みの列を消した。残る列は、鍵・状態・持ち主・時刻だけ。
- `recalculate_face_cluster` (呼び出し 10 か所) と、削除のトリガー `photo_asset_faces_recount` を消した。
- 一覧・人物の代表・見える代表の判定 (`representative_face_in_scope`)・`seen_faces` は、ビューを読む。

### 主クラスタ

- `photo_person_clusters.is_primary` の 1 表現にした。人物ごとに高々 1 つで、部分一意索引 `idx_photo_person_clusters_primary` が守る。
- `photo_people.primary_cluster_id` と、その索引・`relation` の列・`repair_people_primary_clusters`・`clean_relation` を消した。
- 主クラスタは、次の 3 つの関数が決める。
  - `replace_person_clusters`: 人物のクラスタを丸ごと置き換える (作る・直す)。最初に渡したクラスタが主になる。
  - `set_primary_cluster`: 指定したクラスタを主にする。
  - `settle_primary_cluster`: 主が無くなった人物は、残るうちいちばん古く付いたクラスタを主にする。
- クラスタを人物に付ける API (`AssignClusterRequest`) は、`relation` の文字列をやめて `primary: bool` を受ける。画面の人物のページは `relation` を送らなくなった。

### 照合

- 表 `photo_cluster_exemplars` に、クラスタごとの代表の顔の埋め込みを置く。
  - 中身は、クラスタを作った最初の顔と、手で移した・分けた・確かめた顔のうち新しい 7 つ (`CLUSTER_EXEMPLARS_MAX` は 8)。
  - 埋め込みは写しで持つ。写真を解析し直すと顔の行は作り直されるが、クラスタが誰かは変わらない。
- 新しい顔は、持ち主のクラスタの代表の顔と比べ、いちばん似た代表のクラスタに入る (閾値は前と同じ)。
- 照合の事前計算 (書き込みの外で比べる、`face-cluster-match-outside-writer-2026-10-13.md`) の前提は、通し番号にした。
  - `photo_face_match_version` は、代表の顔が増えた・減った、クラスタが隠れた・持ち主が変わったときに、トリガーが進める。
  - 事前計算は、読んだときの番号と持ち主を持つ (`FaceClusterPrematch::holds`)。書き込みの中で番号が同じなら、それを使い、自分の写真の前の顔が足した代表 (`seen_up_to` より大きい id) だけを比べる。
  - 番号が違えば、事前計算を捨てて全部比べる。前は「クラスタの id が `seen_up_to` より大きいか」で見ていたので、既存のクラスタの代表が変わったことは分からなかった。
- 修正の記録 `photo_face_corrections` は、段 U5 で消えていた (書くだけで読まれていなかった)。

## 確かめたこと

- 全体の試験 (Rust 1573 件)・clippy・tsc・eslint が通った。
  - 足した試験: 人物の主クラスタは 1 つ。
    - 最初に渡したクラスタが主になる。主を他の人物に渡すと、残りが主になる。`primary: true` で付けると、それが主になる。
    - 顔を「顔ではない」にすると、数と代表は書き直さなくても変わる。
  - 置き換えた試験 (事前計算):
    - 間にクラスタができると番号が進み、事前計算は使われず、全部の照合がそのクラスタに入る。
    - 番号が同じ間は、見た代表を読み直さない。別の持ち主の写真には使わない。
    - 手で移した顔は、移した先の代表になる。番号が進み、次の似た顔はそのクラスタに入る。
  - テストの補助 `seed_cluster_representative_for_tests` は、列を書かずに顔の確かさで代表を決める。
- dev: スキーマが変わったので、DB を作り直した (前の DB は `metadata.db.bak-p7-2026-10-18`)。
  - 前のクラスタの埋め込みを、代表の顔 186 件として写した。主クラスタは、前の `primary_cluster_id` から 2 件を写した。
  - 顔のクラスタの API は、導出の数と代表を返した (7.7 ms)。人物の API は、主クラスタを返した。
  - 顔が 4 つある写真の写しを上げた。顔は 4 つとも、元の写真と同じクラスタ (51・49・13・76) に入った。写しを消すと、4 つのクラスタの数は元に戻った。
