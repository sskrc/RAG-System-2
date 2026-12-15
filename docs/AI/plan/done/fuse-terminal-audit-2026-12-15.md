# FUSE のマウントの直し方 (2026-12-15)

[fuse-terminal-audit-2026-12-15.md (research)](../../research/done/fuse-terminal-audit-2026-12-15.md) の所見 F1〜F12 の
直し方。**2026-12-15 に全部の段を入れた** (何を変えたかは prs の `fuse-terminal-audit-2026-12-15.md`)。
利用者の決め: 「推奨どおりで進めて、dev で作り直して測ってもいい」(2026-12-15)。決め 1 は (b)、決め 2 は (a)、
決め 3 は (a)。残りは利用者の操作と決めだけで、`user-actions-2026-11-24.md` の U77・U78 へ移した。

## 利用者が決めること (2026-12-15 に推奨どおりと決まった)

1. **F3 の mode の見せ方** (下の段 3)。どれを選んでも、SMB が同じマウントを mode から判定している (research の F3)
   ことを先に確かめる。
   - (a) 保存した mode をそのまま見せる (`mode & 0o7777`)。持ち主の `chmod` が目に見えて、実行ビットが効く。
     group と other のビットは見えるが、実際には何も許さない (ACL が決める)。smbd は other のビットで判定するので、
     **ACL で Write をもらった人が SMB で書けなくなる見込み**。
   - (b) 呼び手ごとに見せる。u は保存した mode、g と o は「この呼び手に ACL が許すもの」(Read→r、Write→w、
     Execute か フォルダーの Read→x)。`ls -l` がその人にできることを言う。いまは属性をカーネルにキャッシュさせない
     (TTL 0) ので呼び手ごとに答えられる。`FS_ATTR_CACHE_PRIVATE` のときは、1 人で使う前提なのでそのまま。
     smbd は利用者になって stat するので、other のビットがその人の権限になり、SMB の判定も ACL と揃う見込み
     (smbd が root に戻って stat する場面があると崩れる。試験が要る)。
   - (c) いまの 0777 のまま。表示は直らない。
   - 実行ビットはどれとも別に、`open` で直せる: 実行の `open` (`__FMODE_EXEC` = `0o40` が届く、research の F3) に
     Execute を求める。カーネルは「どれかの x ビット」しか見ないので、(b) だけでは、持ち主の x が立ったファイルを
     読める他人が実行できてしまう。
   - 推奨は (b) と実行の `open` の判定。端末で見えるものと実際の判定が一致し、SMB とも揃う見込み。
2. **F5 の「書き出して置き換える」保存で共有が外れる** (段 5)。
   - (a) `rename` が既存のファイルを置き換えるとき、置き換える側が持ち主で、置き換えられる側に ACL があれば、その ACL
     (と継承の印) を新しい inode に移す。Samba の「上書きで ACL を保つ」に近い。
   - (b) POSIX ACL (`system.posix_acl_access`) をアプリの ACL に読み書きできるようにして、`sed`・`cp -a`・rsync が自分で写す
     ようにする。uid だけの ACL には写せるが、`*`・Admin・継承は POSIX ACL に無いので、表しきれない。
   - (c) 直さず、文書に「ファイル単位の共有は、置き換える保存で外れる。フォルダーで共有する」と書く。
   - 推奨は (a)。利用者の道具を選ばない。置き換えで `file_uuid` が替わる話 (research の未検証) を先に調べて、
     同じ段で扱うかを決める。
3. **F2 のロック** (段 2)。
   - (a) `lock.rs` と `getlk`・`setlk` を消し、「ロックはカーネルの中、端末のプロセスどうしだけ」を仕様として
     settled-limits に書き直す。
   - (b) `FUSE_POSIX_LOCKS` を求めて FS で持ち、WebDAV の LOCK と突き合わせる (SMB は同じマウントなので、いまも
     カーネルの表で端末と共有されているはず)。`lock.rs` は作り直し
     (F2 の 3 つの誤り)。大きい。
   - 推奨は (a)。いまの動きを変えず、動かないコードと古い記述を消すだけ。
4. **段 1 で dev のバイナリを作り直して測ってよいか。** 測る間、dev のバックエンドが入れ替わる。

## 段

| 段 | 中身 | 所見 | 状態 |
| --- | --- | --- | --- |
| 1 | fuser の ABI を上げる | F1・F9 | ✅ `abi-7-31`・blksize 128 KiB。dev の 256 MiB の書き込みが 106→650〜676 MB/s |
| 2 | ロックの扱いを決めて片付ける | F2 | ✅ (a)。`lock.rs` と `getlk`・`setlk` を消した。settled-limits を書き直した |
| 3 | mode の見せ方 | F3 | ✅ (b) と実行の `open`。端末と SMB (smbclient、使い捨ての利用者) で確かめた |
| 4 | フォルダーの `access(X)` を `lookup` に揃える | F4 | ✅ 持ち主は u ビットに従う (POSIX に寄せた) |
| 5 | 置き換える保存で共有を保つ | F5 | ACL を引き継ぐ (a) は入れて確かめた。共有リンク・公開ページなど inode に結ばれたものが消える件 (research の F5) は、決めを user-actions の U78 へ移した |
| 6 | 書ける人の「今の時刻」の `touch` | F6 | ✅ |
| 7 | バックエンド自身の判定をスレッドでなくプロセスで | F7 | 単体の試験まで済んだ。dev の管理画面のベンチマークは user-actions の U77 へ移した |
| 8 | `opendir` を `visible_among` に、`readdir` の Mutex を短く | F8 | ✅ |
| 9 | 小さいもの | F10 | ✅ `system.acl` の JSON はいまのまま (下) |
| 10 | 短い読み込みを埋める | F11 | ✅ |
| 11 | 落ちた後の大きさを blob と突き合わせる | F12 | ✅ dev で起こして (行が約 42 MB 短い)、直したあと揃うのを確かめた |

### 段 1. fuser の ABI を上げる (F1・F9)

- `Cargo.toml` の fuser に ABI の feature を付ける。候補は `abi-7-31` (fuser 0.14 の上限)。最低でも 7.10 (大きな書き込み)、
  7.9 (時刻の「今」)、7.23 (rename の flags)、7.28 (`FUSE_MAX_PAGES`、1 MiB の要求) が要る。
- **同じ段で必ず直すもの:** `file_attr` の `blksize: 512` (上げると生きる)。4096 以上、書き込みの要求の大きさに合わせて
  128 KiB か 1 MiB にする。
- 届くようになる要求の扱いを見直す: `fallocate_inner` (いまは死んだコード。書けるハンドルか・`PUNCH_HOLE` の扱い)、
  `rename_inner` の `RENAME_NOREPLACE`、`setattr` の `fh`、`TimeOrNow::Now`。
- 7.12 からの `umask` は fuser が `FUSE_DONT_MASK` を求めないので、カーネルが引いたまま来る。いまと同じ。
- 確かめること: dev で 256 MiB の `dd` (いまは 106 MB/s)・`fallocate`・`renameat2(RENAME_NOREPLACE)`・`stat -c %o`、
  `cargo test` の vfs と fsops。
- fuser 自体を 0.14 から上げるかは別の判断にする (API が変わる)。
- F9 は ABI を上げると 256 分の 1 になる。それでも重ければ、ハンドルに「最後に記録した書き手」を持って、別のハンドルの
  書き込みがあったときだけ聞き直す。→ 上げた後は 256 MiB で 256 回になり、重さは見えなかったので、ここまでにした。

### 段 2. ロック (F2)

決め 3 が (a) なら: `lock.rs` と `fuse.rs` の `getlk`・`setlk` を消す (fuser の既定の答えに任せる。カーネルは
`FUSE_POSIX_LOCKS` を求めていない FS には送らない)。settled-limits の SETLKW の行を「ロックはカーネルの中」に書き直す。

### 段 3. mode の見せ方 (F3)

決め 1 の答えで `file_attr` を書き直し、`open_inner` で実行の `open` (`flags & 0o40`) に Execute を求める。(b) なら `file_attr` に呼び手を渡す (lookup・getattr・create・mkdir・
mknod・symlink・link・setattr の答え)。`def.rs` の「VFS Cheeky Hack」のコメントは、カーネルの規則 (実行だけ mode を見る)
に合わせて書き直す。試験: 持ち主の `chmod 600` が見える、`chmod -x` で実行できない、10005 の `ls -l` が ACL どおり、
`test -w` / `test -x` が `ls -l` と食い違わない、
Read だけの人が実行できない。SMB で、ACL で Write をもらった人が書ける・Read だけの人が書けない。

### 段 4. `access(X)` (F4)

`attr.rs` の `access` で、フォルダーへの X は `lookup` と同じく「見えれば通す」にする。`lookup` がその先で子を 1 つずつ
`is_visible` で絞るので、見えないものは増えない。持ち主の `chmod u-x` をどう扱うか (いまは `lookup` が通し `cd` が拒む) も
ここで揃える。POSIX に寄せるなら、持ち主は u-x で `lookup` も拒む。

### 段 5. 置き換える保存 (F5)

決め 2 の答えで `fsops/rename.rs` (置き換える `rename`) か xattr を直す。試験: 1 つだけ共有したファイルを持ち主が
`sed -i` / `rsync` で書き直して、10005 が読み続けられる。

### 段 6. 「今の時刻」の `touch` (F6)

段 1 の後で `TimeOrNow::Now` が来るようになる。`set_attributes` で、atime と mtime の両方が「今」なら、Write を持つ人に許す。
`AttrChange` に「今だったか」を残す。

### 段 7. 自分のスレッド (F7)

`Caller::of_request` で、`req.pid()` がこのプロセスのスレッドか (`/proc/self/task/<pid>` があるか) で判定する。
試験: 別スレッドから自分のマウントを `stat` する単体の試験、dev の FUSE ベンチマーク。

### 段 8. フォルダーの一覧 (F8)

`opendir` の子の絞り込みを `Policy::visible_among` にする。`readdir` は `..` の inode を Mutex の外で引く
(`opendir` で持っておく)。

### 段 9. 小さいもの (F10)

- 255 バイトを超える名前を ENAMETOOLONG に (`names.rs` の長さの違反を `PathTooLong` 側へ)。
- 他プロセスの root の `opendir` をルートでは EACCES に。
- `statfs` に inode の数と、空きとして大きな数を返す。
- シンボリックリンクの `size` を指す先の長さに。
- `system.acl` の JSON は、いまのまま (読んだものを直して書く使い方で困らない) とするか、`inherit`・`inherit_owner` を
  省けるようにするか、段 3 と一緒に決める。→ **いまのまま**にした。省いたときに `false` とすると、フォルダーの
  継承が黙って外れる。3 つ揃っていないと EINVAL のほうが分かりやすい。

### 段 10. 短い読み込み (F11)

`read_handle` を、`size` が埋まるか EOF まで読むようにする。外のマウントの源が短く返す場合の保険。

### 段 11. 落ちた後の大きさ (F12)

まず dev で起こせるか確かめる (書き込みの途中でバックエンドを止める)。起きるなら、起動のときに「前回きれいに止まらなかった」
を印で知り、そのとき書き込み中だった inode (書き込みを始めたときに行へ印を付ける) の行の大きさを blob の大きさに合わせる。
全部の blob を見回すのは重いので、印の付いた inode だけにする。→ 起きた。印は `system_kv` の `fuse-writing:<ino>`
(表を足すと dev・demo・lan の DB を組み直すことになるので、今ある表に置いた)。印が残っていること自体が
「きれいに止まらなかった」なので、別の印は持たない。
