# 顔のクラスタの照合を書き込み接続の外へ出した (2026-10-13)

調査: [sqlite-writer-hold-leftovers-2026-10-13.md](../research/done/sqlite-writer-hold-leftovers-2026-10-13.md)。方針: [face-cluster-match-outside-writer-2026-10-13.md](../plan/done/face-cluster-match-outside-writer-2026-10-13.md)。調査の残り (ディスクの待ち) は [sqlite-writer-hold-leftovers-remaining-2026-10-13.md](../research/done/sqlite-writer-hold-leftovers-remaining-2026-10-13.md)。

## 直したこと

`apply_index_result` ([assets.rs](../../../apps/backend-rs/src/stores/photo_store/assets.rs)) は、顔 1 つごとに、写真の持ち主の有効なクラスタを全部読んで埋め込みを比べていた。これを書き込み接続 (`Database::writer()` の 1 本) を握ったまま行っていた。そのため、持ち主のクラスタが増えるほど、ほかのメタデータの書き込み (FUSE の作成・削除を含む) がその分待った。

- **書き込みの前**: `prematch_face_clusters` ([faces.rs](../../../apps/backend-rs/src/stores/photo_store/faces.rs)) が、読み取りの接続で照合する。先に `MAX(id)` を境として読み、持ち主の有効なクラスタのうち境以下のものを、モデルごとに 1 回だけ読む。各行を写真の全部の顔と比べて、顔ごとの最良を覚える。前は顔ごとに全部を読み直していた。
- **書き込みの中**: `find_or_create_face_cluster` は、前読みが今も成り立つかを確かめる。写真の持ち主が前読みと同じで、前の最良が今も `active` なら、境より大きい `id` のクラスタだけを読み、前の最良と合わせて決める。どちらかが崩れていれば、従来どおり全部を照合する。
- 境で分けてよい理由は、照合が見る列 (埋め込み・モデル・持ち主) をクラスタを作るときの INSERT でしか書かず、状態は active → hidden の一方向だけで、行を消す文が無いこと。`id` は `INTEGER PRIMARY KEY` なので、前読みの後に commit されたクラスタは境より大きい `id` を持つ。同じ写真の前の顔が書き込みの中で作ったクラスタも境より上にあるので、同じ人の 2 つ目の顔はそこに入る。
- 同点は小さい `id` が勝つ (候補の SQL に `ORDER BY id` を付けた)。前の最良は境以下、書き込みの中で読むのは境より上なので、全部を順に読んで最初の最大を取る従来の結果と同じ。
- 書き込みの中の問い合わせは `idx_photo_face_clusters_owner (owner_uid=? AND status=? AND rowid>? AND rowid<?)` の範囲走査で、並べ替えも無い (EXPLAIN QUERY PLAN で確かめた)。

**今後クラスタの行を消す変更を入れるとき**: 消した後に最大の `id` が再び使われると、前読みの後に作られたクラスタを見落とす。照合の結果がずれるだけ (同じ人のクラスタが 2 つになる) で、持ち主の境は越えない。その場合は表を `AUTOINCREMENT` にする。

## 効果

持ち主のクラスタ 1 万個 (512 次元)・顔 20 個 (どれも当たらず、全部と比べる最悪の形) の写真を 3 回反映した。debug ビルド、ホスト。

| | 書き込みを握った時間 (`writer_hold` の `assets.rs` の行、最大) | `apply_index_result` 全体 |
| --- | --- | --- |
| 直す前 | 3,058 ms | 2.94〜3.06 秒 |
| 直した後 | 8 ms | 1.14〜1.18 秒 |

書き込みの中の仕事は、前読みの後に増えたクラスタ (ここでは同じ写真の 20 個) だけになった。全体も短くなったのは、クラスタの埋め込みを顔ごとではなくモデルごとに 1 回だけ読むようにしたため。release の値は測っていない。調査の見込み (1 万個で 20 人の写真が 140 ms ほど) と同じ比なら、書き込みの中は 1 ms を切る。

## 検査

- 試験 `a_face_matched_before_the_lock_sees_what_changed_under_it` ([photo_store/mod.rs](../../../apps/backend-rs/src/stores/photo_store/mod.rs)) を足した。確かめるのは次の 5 つ。
  - 1 枚の写真の 2 つ目の顔が、同じ書き込みで 1 つ目の顔が作ったクラスタに入る。
  - 前読みと書き込みの間に作られたクラスタに入る。
  - 前の最良が統合で hidden になったら、そこには入らず照合し直す。
  - 前読みが成り立つときは、境以下を読み直さない。
  - 持ち主が違えば全部を照合し直す。
- 書き込みの中の 4 つの確かめ (hidden の確認・境より上の読み取り・持ち主の比較・境の使用) は、1 つずつ壊すとそれぞれこの試験が落ちることを確かめた。
- `cargo test --lib` の `photo_store` 52 件が通った。lib 全体 1,507 件のうち 4 件が落ちた。どれも今回触っていないファイルのもので、変更の前の状態では流していない。
  - `logging` の console 出力の検査: `editor_collab.rs` の 1 行。
  - converter_sandbox・rag_index_worker の 2 件: ホストに mount namespace・pdftotext・サンドボックスが無いため。
- `cargo clippy --bins -- -D warnings` は、ホストの clippy 0.1.93 で今回触っていない 14 ファイルに 23 件出た。触った 3 ファイルには、`--tests` を含めて警告が無い。
- **dev の rag-backend は再構築も再起動もしていない。** 次のデプロイの後に、取り込み中の `GET /system/stats` の `database.writer_hold.longest_in_total` で、`assets.rs` の `apply_index_result` の行を確かめる。
