# FUSE のマウントを端末で使えるように直した (2026-12-15)

調査は research の `fuse-terminal-audit-2026-12-15.md` (所見 F1〜F12)、段と利用者の決めは plan の同じ名前の文書。
利用者の決め (2026-12-15): 「推奨どおりで進めて、dev で作り直して測ってもいい」。mode は呼び手ごとに見せ、
置き換える保存は ACL を引き継ぎ、ロックはカーネルの中のものを仕様にした。

## 変えたこと

| 所見 | 変えたこと | 場所 |
| --- | --- | --- |
| F1 | fuser の feature を `abi-7-31` にした (FUSE 7.8 → 7.31)。書き込みが 4 KiB ずつでなく最大 1 MiB で届く。`fallocate`・`renameat2` の flags・`utimensat` の「今」が届く。`st_blksize` を 512 から 128 KiB にした (上げると 512 が効いてしまうため) | `Cargo.toml`・`vfs/def.rs` の `REPORTED_BLOCK_SIZE` |
| F2 | 届かないロックのコード (`vfs/lock.rs`、`getlk`・`setlk`) を消した。ロックはカーネルの中で効く、を `FuseDispatcher` のコメントと settled-limits に書いた | `vfs/fuse.rs`・`research/done/settled-limits-and-non-issues-2026-10-13.md` |
| F3 | 属性の mode を呼び手ごとにした。持ち主には保存した mode、ほかの人には持ち主の u ビットと、group・other にその人の権限 (`VirtualFS::rights`)。実行の `open` (`__FMODE_EXEC` = `0o40`) に Execute を求める | `vfs/def.rs` の `file_attr`・`rights`、`vfs/file.rs` の `open_inner` |
| F4 | `access`・`lookup`・`opendir` が `rights` と `searches` を使う。見えるフォルダーには `cd` でき、持ち主は自分の u ビット (r・x) に従う | `vfs/attr.rs`・`vfs/dir.rs` |
| F5 | 自分のファイルを `rename` で ACL のあるファイルの上に置くと、置き換えられた側の ACL を足す (減らさない) | `fsops/names.rs` の `keep_sharing`・`merged_acl` |
| F6 | atime と mtime の両方が「今」なら、Write を持つ人にも許す (`AttrChange::times_now`) | `fsops/attributes.rs`・`vfs/attr.rs` |
| F7 | uid 0 の要求を、`req.pid` (スレッドの id) が `/proc/self/task/<id>` にあるかで「自分」と判定する | `vfs/def.rs` の `Caller::of_request`・`is_own_thread` |
| F8 | `opendir` の子の絞り込みを `Policy::visible_among` (まとめて 1 回) にした。`readdir` は表の Mutex を持ったまま DB を読まない (`..` は `opendir` で持つ) | `vfs/dir.rs` |
| F10 | 255 バイトを超える名前は ENAMETOOLONG (`name_of`)。他プロセスの root の `ls /mnt/rag` は EACCES。`statfs` に inode の数 (いちばん大きい番号) と空き (`u32::MAX`)。シンボリックリンクの大きさは指す先の長さ。`system.acl` の JSON はいまのまま | `vfs/def.rs`・`vfs/statfs.rs`・`storage/tree/numbers.rs` の `highest_inode` |
| F11 | 読み込みを、頼まれた大きさか終わりまで繰り返す | `vfs/file.rs` の `read_handle` |
| F12 | ハンドルが最初に書いたとき、`system_kv` に `fuse-writing:<ino>` の印を付け、書いたハンドルが全部閉じたら消す。起動のとき (マウントの前) に印が残っていれば、行の大きさを中身の大きさに合わせ、変更を知らせる | `vfs/def.rs` の `note_first_write`・`note_writes_done`・`settle_interrupted_writes`、`storage/tree/attributes.rs` |

F12 の印は `wrote` でなく別の欄 (`OpenedFile::marked`) で持つ。`dd` やシェルの `>` は、開いた直後のカーネルの
`setattr(size=0)` で `wrote` が先に立つので、`wrote` を見ると最初の書き込みを取り逃した (dev で印が付かなかった)。

## 確かめたこと

- `cargo test -p fs --lib` 1777 件、`cargo clippy -p fs --tests` は警告なし。足した試験: mode の見せ方・持ち主の u-x・
  奥のファイルで見えるフォルダーの検索・実行の `open`・`touch` の「今」・置き換える保存の ACL (持ち主と他人のファイル)・
  ENAMETOOLONG・スレッドの判定・途中で止まった書き込みの大きさ。
- dev (`rag-system-dev`) のバックエンドを作り直し、`/mnt/rag/work/` で端末から確かめた (試験のフォルダーは消した)。
  - 書き込み (256 MiB の `dd bs=1M conv=fsync`): 98〜106 MB/s → 610〜676 MB/s。Python の 1 KiB ずつの書き込み
    (64 MiB): 108 → 591〜708 MB/s。`stat -c %o` は 4096 → 131072。
  - 持ち主 (ubuntu): `chmod 600` が `600` と見える。755 のスクリプトは動き、`chmod -x` すると Permission denied。
    `fallocate -l 1M` が成功。`renameat2(RENAME_NOREPLACE)` が新しい名前に成功し、ある名前には File exists。
    `RENAME_EXCHANGE` は Invalid argument (仕様)。300 バイトの名前は File name too long。`df -i` に数が出る。
    シンボリックリンクの大きさが 5。`chmod u-x sub` で `cd`・`cat sub/inner/x`・`touch sub/inner/y` がどれも拒まれ、
    `chmod u-r sub` で `ls sub` が拒まれる。`flock` の 2 つ目は取れない。
  - uid 10005 (奥のファイル 1 つに Read+Write): 上のフォルダーを `ls` でき、`cd` できる。そのファイルは `-rwxrw-rw-`
    (持ち主が 755 にした)、`test -w` は真・`test -x` は偽。`touch` (今) は成功し、`touch -d` は拒まれる。実行は
    Permission denied。持ち主が `sed -i` で直すと inode は替わる (1900→1901) が、ACL は新しいファイルに付き、
    10005 は読み続けられた。
  - コンテナの root: `stat /mnt/rag` は 755 で成功、`ls /mnt/rag` は Permission denied、奥のファイルは ENOENT。
  - 落ちた後の大きさ: 4000 MiB の `dd` の 3 秒目にバックエンドを `SIGKILL` した。直す前は、再起動の後も行が blob より
    約 42 MB 短かった。直した後は、起動のログに `a write was cut off … row=1299185664 content=1358954496` が出て、
    `stat` が blob と同じ 1,358,954,496 を答え、印は残らなかった。普通に閉じた書き込みは印を残さない。

## 確かめていないこと (利用者の操作)

`user-actions-2026-11-24.md` に移した。

- U76: SMB での読み書き (mode が呼び手ごとになったので、smbd の判定が変わる)。
- U77: 管理画面の FUSE のベンチマーク (F7)。
- U78: 置き換える保存で `file_uuid` が替わり、それに結ばれたものが古いファイルと一緒に消えることを受け入れるか。

ssh・git・`cp -p` が mode で困る件 (research の F3) は、mode が本当の値になったので起きないはずだが、試していない。
