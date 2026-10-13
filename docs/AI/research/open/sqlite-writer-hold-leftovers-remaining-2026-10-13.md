# 共有 writer を長く握る書き込みの残り (ディスクの待ち)

[sqlite-writer-hold-leftovers-2026-10-13.md](../done/sqlite-writer-hold-leftovers-2026-10-13.md) の残り。顔のクラスタの照合は 2026-10-13 に書き込み接続の外へ出した ([face-cluster-match-outside-writer-2026-10-13.md](../../prs/face-cluster-match-outside-writer-2026-10-13.md))。測り方 (取り込みと並べた FUSE の作成・削除と読み取り) と VFS の回帰確認の手順は、元の文書にある。

- **ディスクの待ち**: 混んだディスクでは、1 行の書き込み (inode の作成・削除、メディアのメタデータ、タスクの登録) が数百 ms 書き込み接続を握り、背後のチェックポイントも 1 回に最大 2.6 秒かかる。FUSE は並列にしたので、これで止まるのはメタデータを書く要求と、その間ディスクを待つ DB の読み取りだけになった (2026-10-06 の試験で、関係の無いフォルダの読み取りが 100 ms 以上止まった 13 回はこれと見ている)。中身のあるファイルを O_TRUNC で上書きした後の close も、ext4 が書き出しを始めるので混んだディスクでは遅い (変える側のスレッドだけを止める)。dev の保存先は ext4 で使用率 95%、ホストのデスクトップと同じディスクなので、本番のディスクで同じかは分からない。
- **コードで減らせる手**: 2026-10-13 に見た限りでは残っていない。書き込みは WAL・`synchronous = NORMAL` で commit ごとの fsync が無い。チェックポイントは `wal_autocheckpoint = 0` にして、別スレッドの PASSIVE で回している (`db.rs` の `Checkpointer`)。次に見るのは本番のディスクでの `GET /system/stats` の `database.writer_hold.longest_in_total` と `checkpoint`。1 行の書き込みが数百 ms になるなら、ディスクの問題として扱う。
