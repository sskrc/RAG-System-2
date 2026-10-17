# FUSE の書き込み・属性・拡張属性と、ACL の変更・PROPPATCH を FileOps に通した (段 S12b・S12c、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 S12b・S12c (AR-10)。
前の段: `architecture-review-fuse-names-2026-10-17.md` (FUSE の名前の操作)。

段 S12a の後も、マウントの書き込みと属性の変更は VFS が自分でストアを書き、イベントと監査を揃えていた。

- 書くために開いたハンドルは、何も書かずに閉じても「変わった」と知らせていた。インデックスとサムネイルが作り直された。
- 監査の行は `ino:N` だけで、操作の前に書いていた。
- Web の ACL エディタと WebDAV の PROPPATCH は、監査の行を書かなかった。

## 変えたこと

- `fsops::attributes` を置いた。
  - `wrote`: 書き込みのたびに、書いた人を記録する (SR-12・SE-18)
  - `content_size`: ハンドルがためた大きさと日付、次の版を記録する。書き込み 1 回ずつではない (PA-129)
  - `content_written`: 開くときの切り詰めと、preallocate
  - `finished_writing`: 書いたハンドルを閉じたとき。FileModified と、パス付きの監査の行 1 つ
  - `set_attributes`: setattr
  - `change_access`: ACL と持ち主
  - `set_xattrs`: 拡張属性
- VFS のハンドルに「書いたか」(`wrote`) を持たせた。書き込み・preallocate・開くときの切り詰め・開いている間のパスでの大きさの変更で立つ。閉じたときに立っていれば知らせ、立っていなければ何もしない。
- setattr は `set_attributes` だけを呼ぶ。規則は今までと同じ。
  - mode と時刻は持ち主か管理者だけが変えられ、それ以外は EPERM
  - 持ち主とグループは `can_change_owner` で決まる (PA-68)
  - 大きさは Write が要る
  大きさが変わると次の版になる。同じ大きさへの truncate は時刻だけを動かし、版は上げない。書くハンドルが開いていれば、知らせはそのハンドルを閉じるときになる。
- `system.acl` (FUSE)、ACL の削除、Web の ACL エディタは `change_access` を通る。再帰のときは、呼び手が変えてよい項目だけを変え、ほかは数えて残す (PA-6)。変わった inode ごとに AclUpdated を出し、監査の行は 1 つ。Web の側の `apply_acl_update` は消した。
- `user.*` (FUSE) と WebDAV の PROPPATCH は `set_xattrs` を通る。変えてよい人を `Policy::may_change_xattrs` の 1 つにした。持ち主・管理者・Write のある人である。WebDAV は持ち主でも書き込みの bit が無いと断っていたが、マウントと揃えた。
- FUSE の受け口で操作の前に書いていた監査の行 (setattr・open の書き込み・setxattr・removexattr) を消した。行は FileOps が、結果と全体のパスと ino を入れて書く。読み取りの行 (監査の段階が `all` のとき) は VFS に残した。
- 番人 (`the_tree_changes_only_through_file_ops`) の NOT_YET を消した。fsops・storage・stores の外でストアを書く所は、もう無い。番人が見る書き込みに `update_inode`・`unlink_child`・`rename_entry` を、イベントに `AclUpdated` を足した。

## 確かめたこと

- 試験: ACL の再帰 (呼び手のものだけ変わり、ほかは数える、変わった inode ごとの知らせ、監査の行)、持ち主でない人の ACL の変更と持ち主の移しを断る、ハードリンクの両方のフォルダの可視性 (SD-55)、属性の規則 (mode は持ち主、大きさは書き手、同じ大きさは新しい版でない、書くハンドルがあれば知らせを閉じるときに回す、パスでの truncate はすぐ知らせる)。全体の試験 1508 件と clippy。
- dev の FUSE:
  - ファイルを作って書くと `create` と `write size=5` の行が出て、版は 1 になった
  - 書くために開いて何も書かずに閉じると、行も版も動かなかった
  - パスでの truncate で版が 2 になり、`setattr size=2 times` の行が 1 つだけ出た (知らせは出し、`write` の行は重ねない)
  - chmod の行 (`mode=600`) と、拡張属性を付けた・外した行が出た。どの行もパスと ino を持つ
