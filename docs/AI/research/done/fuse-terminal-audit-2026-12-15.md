# FUSE のマウントを端末から操作したときの動き (2026-12-15)

FUSE の実装 (`apps/backend-rs/src/vfs/`) に漏れや問題がないか、Linux の端末から `/mnt/rag` を直接操作したときに
しかるべき動きをするか、権限のコマンドがどうなるかを調べた。直し方は
[fuse-terminal-audit-2026-12-15.md (plan)](../../plan/done/fuse-terminal-audit-2026-12-15.md) に分けた。
**2026-12-15 に、ここから出た修正は全部入った** (prs の `fuse-terminal-audit-2026-12-15.md`)。下の所見は直す前の事実。

## 調べ方

- コードを読んだ: `vfs/` の全部、`fsops/policy.rs`、`common/acl.rs`、`fsops/attributes.rs` の `set_attributes`、
  fuser 0.14.0 の `lib.rs`・`request.rs`・`ll/fuse_abi.rs`。
- dev (`rag-system-dev`、カーネル 7.0.0-48) の `/mnt/rag/work/` に試験用のフォルダーを作り、3 つの立場で操作した。
  終わったら消した。
  - ubuntu (uid 1000): フォルダーの持ち主。ローカルのアカウントなので ACL の `*` は効かない。
  - uid 10005 (`ldap-bind`): アプリの利用者の範囲の uid。管理者ではない。`setpriv --reuid 10005` で動かした。
  - コンテナの root: バックエンドとは別のプロセスの root。
- 手元 (ホスト) に fuser 0.14.0 だけで最小の FUSE を作り、いまの設定 (`default-features = false`、ABI の feature
  なし) と `abi-7-31` を比べた。書き込みの要求の大きさ・届く要求の種類・呼び手の pid を数えた
  (scratchpad の `fusetest`。リポジトリには入れていない)。

## 結果の一覧

| 操作 (端末) | 結果 | POSIX で期待するもの | 判定 |
| --- | --- | --- | --- |
| `ls -l` (どのファイルも) | `-rwxrwxrwx` / `drwxrwxrwx` | 保存された mode | ✗ F3 |
| 持ち主が `chmod 600 a.txt` → `stat` | 成功、表示は `777` のまま | `600` | ✗ F3 |
| 持ち主が `chmod 000 a.txt` → `cat` | Permission denied | 同じ | ✓ |
| `chmod -x s.sh` → `./s.sh` | **実行できた** | Permission denied | ✗ F3 |
| `test -x a.txt` (644) | 偽 (access が答える) | 同じ | ✓ |
| `getfacl a.txt` | `user::rwx group::rwx other::rwx` | 実際の権限 | ✗ F3 (表示だけ) |
| `setfacl -m u:10004:r a.txt` | Operation not supported | (POSIX ACL がないなら同じ) | ✓ |
| 持ち主が `chgrp 1000` / `chown 10004` | 成功 / Operation not permitted | 同じ | ✓ |
| 持ち主が `touch -d 2000-01-01` | 成功 | 同じ | ✓ |
| ACL で Write を持つ 10005 が `touch f` (今の時刻) | **Permission denied** | 成功 (書ける人は今の時刻にできる) | ✗ F6 |
| 10005 が `touch -d …` / `chmod` / `chgrp` | Permission denied / not permitted ×2 | 同じ | ✓ |
| 10005 が `echo >> f` / `truncate -s 0 f` (ACL Write) | 成功 | 同じ | ✓ |
| 10005 が `rm f` (フォルダーに Write なし) | Permission denied | 同じ | ✓ |
| 10005 が見えないファイルを `cat` / `stat` | No such file or directory | (隠す設計) | ✓ |
| 10005 が奥のファイルだけ共有されたフォルダーを `ls` | 共有された道だけ見える | (ghost traversal の設計) | ✓ |
| 同じフォルダーへ `cd` | **Permission denied** | `ls` できるなら入れる | ✗ F4 |
| 同じパスを通して `cat …/inner/shared.txt` | 読めた | 同じ | ✓ |
| 持ち主が `chmod u-x sub` → `ls sub` / `touch sub/inner/x` | どちらも成功 | どちらも Permission denied | △ F4 |
| 持ち主が `chmod u-x sub` → `cd sub` | Permission denied | 同じ | ✓ (ただし上と食い違う) |
| 1 つだけ共有したファイルを持ち主が `sed -i` | 成功。**共有が外れ**、inode が替わった (1878→1879) | 共有は残る (ACL を写す) | ✗ F5 |
| `ln -s` / `readlink` / `ln` (nlink 2) / `mkfifo` | 成功 | 同じ | ✓ |
| `ls -l` のシンボリックリンクの大きさ | 0 | 指す先のパスの長さ | △ F10 |
| フォルダーの nlink | 1 (ルートも) | 2+子フォルダー数 | △ (1 は「数えない」の慣習で害はない) |
| `rmdir` 中身のあるフォルダー | Directory not empty | 同じ | ✓ |
| 開いたまま `unlink` → 読む | 読めた。名前は消えた | 同じ | ✓ |
| `mv dir1 dir2` (フォルダーの中へ) | 成功 | 同じ | ✓ |
| `fallocate -l 1M` | Operation not supported | 成功 | ✗ F1 |
| `renameat2(RENAME_NOREPLACE)` で新しい名前へ | **Invalid argument** | 成功 | ✗ F1 |
| `mv -n` / `mv --exchange` | 成功 (mv が代わりの道を取る) / not supported | 成功 / 成功 | △ F1 |
| `lockf` を別プロセスで重ねる | 2 つ目は EAGAIN | 同じ | ✓ (ただしカーネルの中だけ、F2) |
| `flock` | 成功 | 同じ | ✓ (同上) |
| `df -i` | Inodes 0 | 数 | △ F10 |
| 255 バイトの名前 (ASCII・「あ」×85) | 成功 | 同じ | ✓ |
| 300 バイトの名前 | **Invalid argument** | File name too long | ✗ F10 |
| UTF-8 でない名前 | Invalid or incomplete multibyte… (EILSEQ) | 成功 | △ (UTF-8 だけを持つ設計) |
| コンテナの root が `stat /mnt/rag` | 成功 | — | ✓ |
| コンテナの root が `ls /mnt/rag` / `cat` | No such file or directory | (他プロセスの root は誰でもない、の設計) | △ F10 (ENOENT が stat と食い違う) |
| `dd bs=1M` 256 MiB 書き込み | **106 MB/s** (同じコンテナのローカル: 2.7 GB/s) | — | ✗ F1 |
| `dd bs=1M` 256 MiB 読み込み | 1.6 GB/s | — | ✓ |
| `stat` 500 回 | 46 ms | — | ✓ |

## 所見

### F1. fuser が FUSE のプロトコル 7.8 で話している

`apps/backend-rs/Cargo.toml` の `fuser = { version = "0.14", default-features = false }` は ABI の feature を
1 つも有効にしていない。fuser は `FUSE_KERNEL_MINOR_VERSION = 8` を名乗り、INIT で求める機能は `FUSE_ASYNC_READ` だけになる
(`fuser-0.14.0/src/lib.rs` の `INIT_FLAGS`、`ll/fuse_abi.rs`)。ここから次が起きる。

- **書き込みが 4 KiB ずつ届く。** `FUSE_BIG_WRITES` を求めていないので、カーネルは 1 要求を 1 ページに切る。
  最小の FUSE で 64 MiB を `dd bs=1M` で書くと、いまの設定は **16384 回 (最大 4096 バイト)**、`abi-7-31` は
  **64 回 (最大 1 MiB)** だった。何もしない FS でも 350 MB/s と 2.0 GB/s。
  dev の実物では 1 要求ごとに、受け取り→書き込みの列→スレッド→`write_inner`、そこで `files.wrote()` が SQLite を
  1 回読む (`note_content_writer` の `get_content_writer`) ので、106 MB/s で止まる。
  `def.rs` のコメントが前提にしている「128 KiB の塊」は、いまは届いていない。
- **`blksize` が効かない。** `file_attr` は `blksize: 512` を返すが、7.8 の attr には欄がなく、カーネルは 4096 を見せる
  (`stat -c %o` で 4096。`abi-7-31` では返した値がそのまま見える)。プロトコルを上げると 512 が生きてしまい、
  stdio や Python の書き込みの塊が 512 バイトになる。
- **届かない要求がある。** fuser は次を feature の裏でしか取り次がない (`request.rs`)。
  `fallocate` (7.19、だから EOPNOTSUPP)、`rename` の flags (7.23。カーネルは 7.23 未満の FS には flags 付きを
  EINVAL で返す。だから `RENAME_NOREPLACE` は新しい名前でも EINVAL)、`readdirplus`・`lseek`・`copy_file_range` ほか。
  `file.rs` の `fallocate_inner` と `rename_inner` の flags の扱いは、いまは通らない。
- **`O_TRUNC` は `open` に来ない。** `FUSE_ATOMIC_O_TRUNC` を求めていないので、カーネルは flags から `O_TRUNC` を外し、
  開いた後に `setattr(size=0)` を送る (最小の FS で、`abi-7-31` でも同じ)。`open_inner` の `truncated` の枝は通らない。
  切り詰めは `setattr` の `mark_writing_handles` の側で扱われているので、動きは正しい。
- **「今の時刻にする」が区別できない。** `FATTR_ATIME_NOW` / `FATTR_MTIME_NOW` は 7.9 から。7.8 ではカーネルが
  今の時刻を数値で送るので、`TimeOrNow::Now` は来ない (F6 に関わる)。

### F2. ロック (`getlk` / `setlk`) は FS に届いていない

fuser は `FUSE_POSIX_LOCKS` / `FUSE_FLOCK_LOCKS` を求めず、`FuseDispatcher` に `init()` もない。最小の FS で
`lockf` をかけても、どちらの設定でも `setlk` は来なかった。カーネルは自分の中でロックを持つ。

- 端末のプロセスどうしでは正しく効く (dev で 2 つ目の `lockf` が EAGAIN)。
- SMB は同じマウントを配っている (`setup/container/50-identity.sh` の `path = ${FS_MOUNT_POINT}`)。smbd の
  `posix locking` は既定で有効で、smb.conf は変えていないので、SMB のバイト範囲ロックは端末と同じカーネルの表に載るはず
  (試していない)。
- WebDAV と Web の書き込みとは共有されない。
- `vfs/lock.rs` と `fuse.rs` の `getlk`・`setlk` は通らないコード。仮に届くようにしても、そのままでは動かない。
  `F_OFD_*` は `l_pid` が 0 でないと EINVAL (fcntl(2))、カーネルは「末尾まで」を `end = OFFSET_MAX` で送るのに
  `end == 0` を見ている、`lock_owner` でなく FUSE のハンドルごとに OFD を持つので同じプロセスの 2 つの fd が衝突する。
- `settled-limits-and-non-issues-2026-10-13.md` の「`setlk(F_OFD_SETLKW)` はヘルパースレッドで待つ」は、動いていない
  コードの話になっている。

### F3. 権限の表示がいつも 0777

`def.rs` の `file_attr` は `perm: (inode.mode & 0o7000) | 0o777` を返す。コメントは「カーネルの VFS に止められないため」
とするが、`default_permissions` なしのマウントで、カーネルが mode を見るのは**普通のファイルの実行だけ**
(`fs/fuse/dir.c` の `fuse_permission`: `MAY_ACCESS`/`MAY_CHDIR` は `FUSE_ACCESS` へ、`MAY_EXEC` かつ普通のファイルは
`S_IXUGO` を見る、ほかは通す)。だから 0777 にしても読み書きは何も変わらず、変わるのは次だけ。

- `chmod` が目に見えない。`chmod 600` は保存されるが `ls -l` は 777 のまま。
- 実行ビットが効かない。`chmod -x` したスクリプトが動いた。`open` は Read しか見ないので、読める人は誰でも実行できる
  (マウントは `nosuid,nodev` だが `noexec` ではない)。
- 端末の道具が困る (コードからの推定。dev では試していない): `ssh` は 0777 の鍵を拒む、git はすべてのファイルを
  実行可能と見て mode の差分を出す、`cp -p`・`rsync -a`・`tar` が 0777 を外へ持ち出す。
- `getfacl` は mode から作った `rwx` を見せる。

**SMB はこの 0777 に頼っている。** smbd は同じマウントを配り、ファイルの mode から NT ACL を作って自分で判定する
(`50-identity.sh` のコメント、SE-29)。0777 だから smbd は通し、実際の判定を FUSE に任せている。mode の見せ方を
変えると SMB の書き込みの可否が変わる。

実行のための `open` には印が付いて届く。最小の FUSE で、実行は flags `0o100040` (`__FMODE_EXEC` = `0o40`)、`cat` は
`0o100000` だった。いまの `open_inner` はこの印を見ていない。

mode の意味そのものも POSIX と違う (`common/acl.rs`): group と other のビットはどこでも使われず、gid は何も
許さない。持ち主は mode にかかわらず「見える」(`reads`) が、開くには mode の u ビットが要る (`grants`)。
ほかの人に何を許すかは ACL だけが決める。

### F4. `ls` できるフォルダーに `cd` できない

`lookup` は、親フォルダーの Execute がなくても、そのフォルダーが見えれば (`is_visible`) 通す (ghost traversal)。
`access` は Execute を `check_acl` だけで判定する。`cd` (`chdir`) はカーネルが `FUSE_ACCESS` (X) で聞くので、
次の食い違いになる。

- 10005 は、奥のファイルだけ共有されたフォルダーを `ls` でき、パスを通して読めるが、`cd` できない。
- 持ち主が `chmod u-x sub` すると、`cd sub` は拒まれるが、`ls sub` と `sub/inner` への書き込みは通る
  (持ち主はいつも見えるので、`lookup` の逃げ道を通る)。

### F5. 1 つだけ共有したファイルを「書き出して置き換える」保存をすると共有が外れる

`sed -i` は一時ファイルに書いて `rename` で置き換える。新しい inode の ACL は空なので、ファイル単位で共有していた
10005 はそのファイルも、そこへ至るフォルダーも見えなくなった。同じ保存の仕方をする道具は多い (`sed -i`、`perl -i`、
rsync、多くのエディタとオフィスの保存)。

- `sed` などは POSIX ACL (`system.posix_acl_access`) を写そうとするが、このマウントは EOPNOTSUPP なので写らない。
- フォルダーに付けた継承する ACL の下なら、新しいファイルも継承するはず (`new_inode` の `inherit`。コードからの推定。
  dev では試していない)。
- inode が替わるので、そのファイルに結ばれたものは古い inode と一緒に消える (2026-12-15 にスキーマとイベントの
  受け手を読んだ)。`metadata.sql` で `inodes(ino)` に `ON DELETE CASCADE` で結ばれている表: `shares` (共有リンク)・
  `published_pages` (公開ページ)・`media_metadata`・`media_transcriptions`・`media_frame_captions`・
  `media_image_captions`・`photo_assets`・`rag_index_state`・`rag_unit_texts` ほか。`FileDeleted { file_uuid }` の
  受け手: RAG の索引・サムネイル・ストーリーボード・写真の行・共同編集のセッション (`editor_collab/events.rs`)。
  新しい inode は作られた・書かれたものとして索引とサムネイルが作り直されるが、共有リンク・公開ページ・写真の
  人物やアルバムの行は戻らない。置き換えをするのはマウントの `rename` だけ (`fsops/rename.rs` の移動は
  `no_replace`)。

### F6. ACL で書ける人が `touch` できない

`fsops/attributes.rs` の `set_attributes` は、時刻の変更をすべて「持ち主 (か管理者) だけ」とする。POSIX は、
書ける人が両方を「今の時刻」にすることを許す (`utimensat(…, NULL)`)。`make` やエディタの一部はこれを使う。
dev の `touch` (uutils coreutils 0.10.0) も `utimensat(fd, NULL, [UTIME_NOW, UTIME_NOW])` で呼んでいた (strace)。
F1 のとおり、7.8 では「今」と任意の時刻をカーネルが区別して送らないので、プロトコルを上げないと正しく分けられない。

### F7. バックエンド自身のスレッドからの要求が「他のプロセスの root」になる

`Caller::from` は `req.pid()` を `std::process::id()` と比べる。カーネルが送るのは**スレッドの id** で、プロセスの id
ではない (`task_pid(current)`)。最小の FS で、Python の別スレッドから `stat` すると、getpid 1910868 に対して
`req.pid` は 1910869 (そのスレッドの id) だった。バックエンドで自分のマウントを読むのは、管理画面の FUSE の
ベンチマーク (`api/system.rs`、`spawn_blocking` の中の `measure_mount`) で、主スレッドではないので、uid 0 でも
`FOREIGN_ROOT_UID` として判定され、ベンチマーク用のフォルダーが見えないはず。dev で実際に失敗するかは試していない
(管理者の POST が要る)。dev の `metadata.db` の `system_kv` にある最後の記録は 2026-10-27 10:17 で、
他プロセスの root を誰でもない扱いにした 10-31 (fuse-root-from-other-processes-2026-10-31.md) より前だった。
その書き込みは 104 MB/s で、F1 の 106 MB/s と合う。

### F8. フォルダーを開くたびに子の数だけ見える判定をする

`dir.rs` の `opendir` は子ごとに `is_visible` を呼ぶ。自分が直接読めないフォルダーの子は
`is_visible_via_descendants` の問い合わせが 1 つずつ走る。Web の一覧は 12-11 から `Policy::visible_among` でまとめて
聞いている (explorer-huge-folders-2026-12-11.md) が、マウントは古いまま。管理者でない利用者が大きなフォルダーを
`ls` すると遅い (測っていない)。`readdir` は `open_dirs` の Mutex を持ったまま `get_inode` (".." のため) を呼ぶので、
フォルダーの一覧どうしがその間だけ直列になる。

### F9. 書き込み 1 回ごとに SQLite を 1 回読む

`write_inner` は毎回 `files.wrote()` → `note_content_writer` → `get_content_writer` を呼ぶ (書き手が替わったときだけ書く)。
F1 の 4 KiB と重なり、256 MiB で 65536 回。プロトコルを上げれば 256 分の 1 になる。

### F10. 小さいもの

- 255 バイトを超える名前が EINVAL。`validate_component_name` の長さの違反が `InvalidName` になる。POSIX では
  ENAMETOOLONG (道具はこれで「長すぎる」を見分ける)。
- `system.acl` に書く JSON は `entries`・`inherit`・`inherit_owner` の 3 つが揃っていないと EINVAL
  (`Acl` に `#[serde(default)]` がない)。`getxattr` で読んだものをそのまま直して書くなら困らない。
- 他プロセスの root は `stat /mnt/rag` できるが、`ls /mnt/rag` は「No such file or directory」になる (`opendir` が
  `is_visible` で ENOENT)。何も見せないのは設計どおりだが、`stat` では在ると答えたものを `ls` では無いと答えている。
- `statfs` の `f_files`・`f_ffree` が 0。`df -i` が 0 を出す。空き inode を見て止まる道具がある (試していない)。
- シンボリックリンクの `st_size` が 0。
- 名前は UTF-8 だけ (EILSEQ)。設計どおり。

### F11. 読み込みが 1 回の `read` で終わる (コードからの推定)

`read_handle` は `file.read()` を 1 回だけ呼ぶ。FUSE で `direct_io` でないとき、途中で短い答えを返すとカーネルは
そこを EOF とみなし、残りを 0 で埋める。いまの `BackendFile` (`StdFile`・`MirroredWrite`) はローカルのファイルなので、
EOF 以外で短くなることはまずない。外のマウントの源がネットワークのファイルシステムのときに起きうるかは確かめていない。

### F12. 書き込み中にバックエンドが落ちると、行の大きさが中身より小さいまま残る (コードからの推定)

書き込んだ大きさは最大 1 秒 (書き込みが止まれば 0.5 秒の見回り) inode の行に書かれない (settled-limits の PA-129)。
その間にバックエンドが落ちると、blob には書いた中身があるのに、行の大きさは古いまま残る。起動のときに blob の大きさと
行を突き合わせる道は見つからなかった (`storage/`・`fsops/` を探した)。カーネルは行の大きさ (getattr) を信じるので、
ファイルは短く見え、続きは読めない。dev の入れ直しはコンテナを `lxc stop --force` で止めるので、起きうる。
実際に落として試してはいない。

## 正しく動いたもの

持ち主でない人の `chmod`・`chown`・`chgrp`・時刻の指定は拒まれる。持ち主は自分のグループへ `chgrp` できるが、
他人へ `chown` できない。ACL の Write で追記と切り詰めができ、フォルダーに Write がなければ消せず作れない。
見えないものは ENOENT で、名前の存在も漏れない。ハードリンク・シンボリックリンク・FIFO・`user.*` の拡張属性・
中身のあるフォルダーの `rmdir` (ENOTEMPTY)・開いたままの `unlink`・ローカルのプロセスどうしのロック・
255 バイトの名前・フォルダーの移動は、POSIX どおりに動いた。読み込み (1.6 GB/s) と `stat` (1 回 0.09 ms) は速い。

## 未検証

- F3 の ssh・git・`cp -p` への影響 (コードとカーネルの規則からの推定)。
- F5 のフォルダー継承の ACL の下での保存。
- F2 の SMB のロックが端末のロックと衝突するか。
- ~~F3 の mode を変えたときの SMB の動き。~~ 2026-12-15 に変えた後で確かめた (prs)。
- F7 のベンチマークが dev で実際に失敗するか。
- F8 の遅さの量。
- F11 の外のマウントでの短い読み込み。
- ~~F12 を実際に落として起こすこと。~~ 2026-12-15 に起こした: 4000 MiB の `dd` の 3 秒目にバックエンドを
  `SIGKILL` すると、行は 1,296,039,936 バイト、blob は 1,340,080,128 バイトで、再起動の後も短いままだった。
- ~~ABI を上げたときの dev の実物の書き込みの速さ。~~ 2026-12-15: 256 MiB の `dd` が 98〜106 → 650〜676 MB/s、
  Python の 1 KiB ずつの書き込みが 108 → 591〜708 MB/s (prs)。
