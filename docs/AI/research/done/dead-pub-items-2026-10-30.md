# 使われない pub の指摘 17 件 (2026-10-30)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): AR-107 は行わない。11-24 にスキャンを直して流し直した数は 31 件 (チャットを戻した分で増えた)。


`scripts/dead-pub-scan.sh` (lib の `pub` を `pub(crate)` に絞った写しを組み、rustc の dead_code が出すもの) の結果。直し方は書かない。方針の行は [architecture-review-leftovers-remaining-2026-11-15.md](../../plan/done/architecture-review-leftovers-remaining-2026-11-15.md) の AR-107-a。

## 何が起きているか

- このスクリプトは、2026-10-19 の workspace の分割 (rag-core を `core/` に出した) から、写しを組めずに落ちていた。クレートが `include_str!` で `../../deploy`・`../../setup/constants.json`・`../../scripts/setup/gpu_probe.py` を読むのに、写しがバックエンドの下だけだったため。2026-10-30 に、リポジトリの並びごと写すよう直した (prs `architecture-review-ci-assets-2026-10-30.md`)。
- 組めるようになって、fs クレート (`src/`) に次の 17 件が見つかった。「テストからしか使わない」ものも含む。rag-core (`core/`) の `pub` は絞っていない (絞ると fs が組めない) ので、このスクリプトは core の死蔵を見ない。

## 指摘 (すべて `apps/backend-rs/` の下)

```
associated function `errno_of` is never used @ src/common/fs_error.rs:112:19
associated items `empty`, `pools`, and `get_pools` are never used @ src/storage/mod.rs:53:19
associated items `new_inode`, `is_admin_uid`, `can_change_acl`, `authorize_unlink`, and `authorize_link` are never used @ src/vfs/def.rs:401:19
field `admins` is never read @ src/vfs/def.rs:126:9
field `removed` is never read @ src/storage/drive.rs:353:9
field `row_use` is never read @ src/services/user_jobs/dubbing.rs:47:9
method `counted` is never used @ src/stores/photo_store/mod.rs:561:19
method `quota` is never used @ src/storage/drive.rs:668:8
method `sender` is never used @ src/common/event.rs:165:19
method `statfs` is never used @ src/storage/drive.rs:971:19
methods `claim`, `claim_many`, and `peek` are never used @ src/stores/task_queue_store.rs:359:19
methods `parent`, `name`, and `replaces` are never used @ src/fsops/create.rs:38:19
methods `root` and `statfs` are never used @ src/storage/local_dir.rs:79:19
methods `unlink_child`, `rename_entry`, and `get_recursive_size` are never used @ src/storage/tree.rs:1450:19
struct `AboutResponse` is never constructed @ src/storage/drive.rs:330:8
struct `StorageQuota` is never constructed @ src/storage/drive.rs:336:8
variant `Disabled` is never constructed @ src/services/liveness.rs:43:5
```

## 影響

CI に足した段 (`continue-on-error: true`) は、これが 0 件になるまで警告として出るだけ。0 件にしたら `continue-on-error` を外す。
