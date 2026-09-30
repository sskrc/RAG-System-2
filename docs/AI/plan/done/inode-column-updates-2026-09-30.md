# inode の列ごとの更新 (PA-86) の方針 (2026-09-30)

調査: [project-audit-2026-09-25.md](../../research/open/project-audit-2026-09-25.md) の PA-86。
元の計画: [project-audit-fixes-remaining-2026-09-28.md](../open/project-audit-fixes-remaining-2026-09-28.md) の段 12 (規模 L なので、「決めること」のとおりここに切り出した。結果は元の計画の PA-86 の行に書く)。

## 何を直すか

inode を変える手段が `save_inode(完全な Inode)` だけで、全部の列を渡された値で上書きする。呼び出し側は reader で `get_inode` → 書き換え → `save_inode` と読み書きを分けているので、その間に別の書き手がコミットした変更 (ACL の取り消し・大きさ・mode・所有者・xattr) は、古いコピーで黙って巻き戻る。

## 決めたこと

- 計画の案は列ごとの 6 つの関数 (set_content_meta / set_acl / set_mode / set_owner / set_xattr / set_times) だったが、**変える列だけを持つ `InodeUpdate` を 1 つの `MetadataStore::update_inode(ino, &InodeUpdate)` に渡す**形にする。1 回の呼び出しで大きさと mtime と ctime のように複数の列を変える場所が多く、6 つだと 1 つの変更が複数のトランザクションに割れる。
- SQLite は 1 つの書き込みトランザクションで、渡された列だけを `UPDATE` する。ACL は渡されたら丸ごと置き換え (行と inherit の 2 列)、xattr は名前ごとに入れる・消す (ほかの名前には触らない)。大きさを変えたら blob の行の大きさも揃える。行が無ければ `false`。
- trait の既定 (gdrive・ローカル FS) は今までどおり読んで当てて `save_inode`。それらの `save_inode` は列を持たないか、名前と親しか見ない。
- `save_inode` は新規作成と、作成に準じる複製 (WebDAV の COPY) だけに残す。残った呼び出しは、許した場所の一覧と突き合わせるテストで増やさない。

## 段

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 1 | `InodeUpdate` と `update_inode` (trait の既定・SQLite・routing・object backend)。古いコピーからの 2 つの更新が両方残るテスト | ✅ |
| 2 | VFS: `update_content_metadata`・chmod・chown・utimens・setattr の ctime / crtime・link・xattr (system.acl と user.*) | ✅ |
| 3 | API とバックエンド: `apply_acl_update`・回転 (`rotate_image_file`)・WebDAV の PROPPATCH・object の `replace_blob` / `materialize`・trait の既定の `replace_file_contents` | ✅ |
| 4 | `save_inode` の残りの呼び出しを許した一覧と突き合わせるテスト | ✅ |
| 5 | PA-129: 開いたままのハンドルの大きさを 1 秒ごとに行に書く (段 1 の列の更新があるので、別のスレッドから書いてもほかの列を巻き戻さない) | ✅ |

## 結果 (2026-09-30)

全部の段を入れた。記録は [project-audit-storage-backends-2026-09-30.md](../../prs/project-audit-storage-backends-2026-09-30.md) の PA-86 と PA-129。段 5 の 1 秒ごとの書き込みは、0.5 秒ごとに見て、最後に行へ書いてから 1 秒たったハンドルの大きさを書く。ハンドルの大きさを行へ書く 3 か所 (FUSE の書き込みの途中、release、この見回り) は 1 つのロックで順に書くので、古い大きさが新しい大きさの後に書かれることはない。
