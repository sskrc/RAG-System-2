# 書き手が WAL を使い直すときの fsync を減らした (2026-10-26)

調査: [sqlite-writer-hold-leftovers-remaining-2026-10-13.md](../research/done/sqlite-writer-hold-leftovers-remaining-2026-10-13.md)。方針: [sqlite-wal-restart-sync-2026-10-26.md](../plan/done/sqlite-wal-restart-sync-2026-10-26.md)。

## 何が起きていたか

混んだディスクで、1 行の書き込みが書き込み接続 (`Database::writer()` の 1 本) を数百 ms〜2 秒握っていた。10-13 には「ディスクの待ちで、コードで減らせる手は無い」と見ていたが、書き手は commit の中で fsync していた。

SQLite は、WAL を最初から使い直す書き込みの中で、WAL のヘッダを fsync する。`synchronous = NORMAL` でもそうする。使い直すのは、チェックポイントが WAL を全部 DB に戻した後の、最初の書き込み。10-06 から別スレッドが毎秒チェックポイントしていたので、前の書き込みから 1 秒より空いた書き込みは、ほぼ毎回これを踏んでいた。dev では mkdir 1 回ごとに FUSE の書き手のスレッドが 1 回 fsync し、混んだディスクではそれが 1 回 1 秒を超えた。

## 直したこと

[db.rs](../../../apps/backend-rs/src/stores/db.rs) の `Checkpointer` は、WAL が 4,000 フレームに達したときだけ PASSIVE のチェックポイントを回す (確かめるのは毎秒のまま)。

- WAL の大きさは、書き手の接続に付けた WAL フック (`watch_wal`、`rusqlite::ffi::sqlite3_wal_hook`) が commit ごとに `AtomicU64` に書く。rusqlite 0.31 には WAL フックの安全な API が無いので ffi で付けた。フックが指す値は `Database` の `wal_frames` が持ち、`writer` より後に宣言して、接続より長く生きるようにした。
- `PRAGMA wal_autocheckpoint` を設定すると SQLite はフックを付け替えるので、フックは `wal_autocheckpoint = 0` の後に付ける。
- チェックポイントが全部を DB に戻したら、値を 0 にする (`compare_exchange`。その間に commit があれば、その値を残す)。
- 境の 4,000 は、wal-index の最初のハッシュ表 (4,062 フレーム) に収まる大きさ。そこまでは、読み手がページを探す手間が SQLite の既定の 1,000 フレームと変わらない。
- `/system/stats` の `database.checkpoint` は、回したチェックポイントだけを数える。前は WAL に何か残っていれば毎秒数えていた。

### 耐久性

チェックポイントの間の commit は fsync されない。カーネルの書き戻し (ext4 で約 30 秒) でディスクに残る。10-06 より前、SQLite の既定と同じ。10-06 からの毎秒のチェックポイントは、ついでに commit を 1 秒以内にディスクに残していた。

WAL を別スレッドから毎秒 fdatasync して 1 秒を保つ形も試した。混んだディスクでは書き手の次の書き込みが最長 0.66 秒止まったので、入れていない。

## 効果

dev で、FUSE に mkdir と rmdir を 1.5 秒ごとに 90 秒くり返した。同じディスクに 1 GiB のファイルを書き続けて混ませた。前 (毎秒チェックポイント) と後を交互に 2 回ずつ。

| | 前 | 後 |
| --- | --- | --- |
| mkdir の p50 | 154 ms・65 ms | 4.8 ms・5.4 ms |
| mkdir が 100 ms 以上 | 48 回中 28 回・51 回中 22 回 | 56 回中 11 回・54 回中 15 回 |
| FUSE の書き手のスレッドの fsync | 35 回 (計 5.6 秒)・34 回 (計 7.2 秒) | 0 回・0 回 |

この比較の間、ホストでは kworker が CPU 4 と 11 を使い続けていて、fs のスレッドは CPU を待っていた (cgroup の `cpu.pressure` の full が 100 秒で 16 秒)。残る止まりと、関係の無いフォルダの読みの止まり (前後とも約 2% の読みが 100 ms 以上) はそちらで、書き込み接続の外にある。分け方は調査の文書にある。

## 検査

- 試験を 2 本にした ([db.rs](../../../apps/backend-rs/src/stores/db.rs))。
  - `a_full_wal_is_checkpointed_off_the_writer`: 書き手は自動チェックポイントをしない。1 つの commit で 4,000 フレームを超えると、5 秒以内に別スレッドが全部を DB に戻す。
  - `a_small_wal_is_not_started_over`: 小さい WAL は、2 回のチェックポイントの時間をおいても使い直さない (WAL のヘッダの salt が変わらない)。境を 0 (前の振る舞い) にすると落ちることを確かめた。
- `cargo test -p fs` は 1,513 件が通った (dev のコンテナ)。`cargo clippy -p fs --all-targets` で `db.rs` の警告は 0。ほかに出る 3 件 (`ani_cursor.rs`・`subtitle_translate.rs`) は今回触っていないファイル。
- dev で VFS の回帰確認 ([元の調査](../research/done/sqlite-writer-hold-leftovers-2026-10-13.md) の手順) を流した: git clone OK、作成と unlink 300 回で EIO 0、unlink の p99 1.82 ms。
