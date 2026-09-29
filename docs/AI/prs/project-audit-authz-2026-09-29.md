# 監査 段 6: ファイル操作の認可を 1 か所にまとめる (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 6。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-8 (high): ディレクトリの再帰削除で配下の権限を確認せず、他のユーザーの非公開フォルダを消せる

Web の削除は「親に書き込めるか」しか見ず、対象が見えるかも、sticky bit も、配下のディレクトリへの書き込み権も見ていなかった。FUSE では EACCES になる操作が、API からは通った (inode 番号は連番なので、見えないディレクトリも番号で指せる)。

| 何を変えたか | どこ |
| --- | --- |
| 共通部品 `authorize_unlink(state, parent, target, uid, with_contents)`。対象が見える (見えなければ 404)・親の Write・sticky な親 (1777) なら親か対象の所有者か管理者・`with_contents` なら配下のディレクトリごとに同じこと (Write と sticky) と、配下の全部が見えることを、消す前に全部確かめる。FUSE の unlink / rmdir と同じ規則 | `api/util.rs` |
| 入口: Web の削除 (`delete_file`)・mkdir の上書き (`create_directory` の overwrite)・アップロードの上書き (`delete_existing_if_needed`。通常・分割の完了・公開共有のアップロード。公開共有は共有の作成者として)・WebDAV の DELETE と COPY / MOVE の上書き・AI チャットの削除 (対象自身の Write しか見ていなかった) | `api/files.rs`、`api/upload.rs`、`api/shares.rs`、`api/webdav.rs`、`ai_chat/operations.rs` |

移動・改名 (rename / batch_move / AI の移動) は PA-42・PA-307、FUSE の親の Execute は PA-67 で、同じ部品を使う。

### 確認

- `cargo test --lib` 591 件 (足したもの 3 件: 共用フォルダの中の他人の非公開フォルダは消せず (404)、持ち主は消せる・sticky なディレクトリでは親か対象の所有者か root だけ・自分のフォルダでも見えない他人のファイルが入っていれば中身ごとは消せず、移動・改名 (中身を見ない) はできる)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa8/sub/a.txt` を作り、`DELETE /api/fs/fs/files/<ino>` で 200、中身ごと消えた (今までの削除が壊れていないこと)。無認証の dev は操作者が管理者なので、断る側は単体テストで見ている。

## PA-42 (medium)・PA-307 (medium): 移動・改名が、元の親ディレクトリの書き込み権限と sticky bit を確認しない

Web の rename と batch_move、AI チャットの移動は、対象自身の Write (と移動先) しか見ていなかった。元の親に書き込めないユーザーでも、ファイルに Write を渡されていれば、そのフォルダから持ち出せた。

| 何を変えたか | どこ |
| --- | --- |
| rename は、対象ではなく親への `authorize_unlink(parent, target, uid, false)` (親の Write と sticky、対象が見えること) を求める。移動と同じく中身は見ない | `api/files.rs` の `rename_file` |
| batch_move は項目ごとに、元の親への `authorize_unlink` を通らなければ飛ばす (今までどおり、飛ばした分は `moved_count` に入らない) | `api/files.rs` の `batch_move_files` |
| AI チャットの移動も同じ | `ai_chat/operations.rs` の `execute_move_file` |

### 確認

- `cargo test --lib` 594 件 (足したもの 2 件: 1001 のフォルダ (1002 は読めるが書けない) の中の、1002 に Write を渡したファイルを、1002 は改名できず (403) 持ち出せない (moved_count 0)。持ち主の 1001 は改名できる)。clippy 0 件。

## PA-27 (high)・PA-68 (medium): FUSE の removexattr("system.acl") に権限の確認が無く、所有者が chown で任意の uid に譲れる

PA-27: FUSE の `removexattr` は呼び出し元を見ておらず (引数が `_req` だった)、見えるだけのユーザーが他人の (ルートを含む) ACL を消せた。ACL 以外の属性 (user.* と WebDAV の dead property) の set / remove も確かめていなかった。PA-68: FUSE の chown は所有者なら通したので、所有者が任意の uid にファイルを譲れた (Web API は所有者の変更を管理者に限っている)。

| 何を変えたか | どこ |
| --- | --- |
| 共通の規則 `Inode::can_change_acl` (管理者・所有者・ACL の Admin) と `Inode::can_change_owner` (uid は root と管理者だけ、所有者は自分が属する group にだけ gid を変えられる) | `common/inode.rs` |
| FUSE の `can_change_acl` (root を管理者として) と `can_change_xattrs` (root・管理者・所有者・Write)。setxattr / removexattr の ACL は前者、それ以外の属性は後者 | `vfs/def.rs`、`vfs/xattr.rs` |
| FUSE の setattr の uid / gid は `can_change_owner`。group に属するかは `admin_groups::uid_is_member_of` (users の root を足すバグを避けて、group の項目で確かめる) | `vfs/attr.rs`、`common/admin_groups.rs` |
| Web の update_acl の確認も `can_change_acl` にした (中身は同じ) | `api/files.rs` |

### 確認

- `cargo test --lib` 596 件 (足したもの 3 件: ACL を変えられるのは管理者・所有者・ACL の Admin だけ・ACL 以外の属性は所有者か Write・所有者は別の uid に譲れず、自分の group には移せる)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動) の FUSE で、root がフォルダに `1001: [Read, Execute]` の ACL を付け、uid 1001 で (アカウントの無い uid に setuid した python から) 試した: フォルダの `system.acl` の removexattr は EACCES で ACL は残る・フォルダの `user.x` は EACCES・自分のファイルを root に chown すると EPERM で所有者は 1001 のまま・自分のファイルの `user.x` はできる。直す前はどれも通った。確かめたあとフォルダは消した。
  - dev は無認証の構成で、操作者の uid 1000 (`FS_NO_AUTH_UID`) は管理者扱いになるので、別の uid で試した。

## PA-6 (high): 再帰の ACL の更新が配下の所有者を全部書き換え、フォルダの所有者が配下の他人のファイルを奪える

所有者の確認は、送られてきた owner_uid を対象のフォルダの所有者と比べるだけだった。再帰にすると、同じ owner_uid / owner_gid と ACL を配下の全部に書き込んでいた。AclEditor は、管理者なら所有者の欄を触っていなくても毎回今の所有者を送るので、管理者が再帰で ACL を変えるたびに、配下の他人のファイルが全部フォルダの所有者のものになっていた (元の所有者はどこにも残らない)。管理者でないフォルダの所有者も、自分の uid を送れば確認を通り、配下の他人のファイルを自分のものにできた。

| 何を変えたか | どこ |
| --- | --- |
| 今と同じ owner_uid / owner_gid は無視する。変わるときは `Inode::can_change_owner` (PA-68 と同じ規則) で確かめ、通らなければ 403 | `api/files.rs` の `update_acl` |
| 配下の所有者を変えるのは、新しい `recursive_owner: true` のときだけ。そのときも配下ごとに `can_change_owner` を確かめる | `api/files.rs` の `apply_acl_update` (`OwnerChange`) |
| 再帰の ACL は配下ごとに `can_change_acl` を確かめ、変えられないものは飛ばす (その下は続けて見る)。飛ばした数を `{"status":"updated","skipped":n}` で返す | 同上 |
| AclEditor は所有者の欄が変わったときだけ owner_uid / owner_gid を送る。再帰で所有者を変えるときだけ「所有者も配下のすべてに変える」の切り替えを出し、`recursive_owner` を送る | `FileExplorer/Modals/AclEditor.tsx`、`locales/{ja,en}/translation.json` |
| AclEditor の管理者の判定が `user.uid === 0` で、root 以外の管理者 (OIDC / NSS の管理者、無認証の dev の操作者) には所有者の欄が出ていなかった。サーバーと同じ `is_admin` にした | `FileExplorer/FileExplorer.tsx` |

### 確認

- `cargo test --lib` 599 件 (足したもの 3 件: 管理者が再帰で ACL を変えても配下の所有者は変わらない・フォルダの所有者は配下の他人のファイルの ACL を書き換えられず (skipped 1) 所有者も奪えない・管理者は `recursive_owner` を付ければ配下ごと譲れる)。clippy 0 件。vitest 986 件、tsc と eslint (エラー 0)。
- 実画面 (API は CDP で模擬し、PUT の中身を記録した): 管理者でフォルダの ACL を開き、再帰だけを入れて保存すると owner_uid は送られない・所有者 UID を 1003 にすると切り替えが出て、入れなければ `recursive_owner: false`、入れれば `true`。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa6` (root の所有) の中に 1001 と 1002 のファイルとフォルダを作り、`PUT /api/fs/files/<ino>/acl` を 3 回送って DB の uid / gid を読んだ。今の所有者を付けた再帰では配下の所有者はそのまま (直す前は全部 0 になった)・owner_uid 1004 だけならフォルダだけが 1004・`recursive_owner: true` なら配下も全部 1005 (gid は送っていないのでそのまま)。確かめたあとフォルダは消した。
  - FUSE の stat は API で変えた所有者をすぐには返さなかった (カーネルの属性キャッシュ。PA-132 と同じ話) ので、DB を読み取り専用で見た。

## PA-67 (medium): FUSE だけが親の Execute を求め、Read+Write で共有されたユーザーが SMB / FUSE で削除・改名・mkdir できない

FUSE の unlink / rmdir / rename / mkdir は親に Write と Execute を求めたが、Web はフォルダを Read (+ Write) で共有し、Execute は見ない。ACL に Execute を入れる人はほとんどいないので、Read+Write で共有されたユーザーは SMB でファイルを作れても (create は Write だけを見る)、消すことも改名することもフォルダを作ることもできなかった。

| 何を変えたか | どこ |
| --- | --- |
| ディレクトリでは、ACL (本人と `*`) の Read で Execute (中を探す) も満たす。ファイルの Execute と、所有者 (mode のまま) は変えない | `common/inode.rs` の `check_acl` |
| FUSE で名前を外す操作の確認を `VirtualFS::authorize_unlink` 1 か所にした。対象が見える (カーネルの dentry キャッシュは全ユーザーで共有なので、他人が lookup した名前がここに届きうる)・親の Write と Execute・sticky な親では親か対象の所有者か管理者。Web の `authorize_unlink` (PA-8) と同じ規則 | `vfs/def.rs` |
| 入口: unlink・rmdir・rename の元と、rename で置き換えられる名前 (見えない名前は黙って消さずに EACCES)。3 か所に同じ sticky の確認が別々に書いてあり、rmdir だけ EACCES を返していた (POSIX は EPERM) | `vfs/file.rs`、`vfs/dir.rs` |

### 確認

- `cargo test --lib` 601 件 (足したもの 2 件: Read+Write のフォルダでは中の名前を外せ、Read だけでは EACCES・見えないファイルは ENOENT・ファイルの Read は Execute にならず、所有者は mode のまま / sticky なフォルダでは他人の名前を外せず (EPERM)、持ち主・フォルダの所有者・root は外せる)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): root が FUSE で `/_pa67` を作って `1002: [Read, Write]` の ACL を付け、uid 1002 (setuid した python) で create・mkdir・rename・unlink・rmdir が全部通った。直す前のコードでは、create 以外は親の Execute が無いので EACCES になる (コードを読んで確かめた。直す前の実機は試していない)。確かめたあとフォルダは消した。

## PA-130 (low): 所有者が chmod u-r すると、自分のファイルが FUSE でも Web でも見えなくなり、戻すことも消すこともできない

所有者が見えるかどうかを mode の u+r で決めていた (FUSE の `Inode::is_visible` と、Web の `check_visible` に同じ判定が別々に書いてあった)。`chmod 000` のあと所有者は lookup で ENOENT になり、chmod で戻すことも、消すこともできなかった。

| 何を変えたか | どこ |
| --- | --- |
| 見えるかどうかは `Inode::is_visible_by_owner_or_acl` 1 つ: 所有者 (mode に関係なく)、または ACL の本人か `*` の Read。FUSE の `is_visible` と Web の `check_visible` がこれを呼ぶ | `common/inode.rs`、`api/util.rs` |

- FUSE の open (中身を読む) は今までどおり `check_acl` で mode を見て断る。
- Web には「見える」と別の中身の確認が無いので、Web では所有者は中身も読める。mode は所有者しか縛らず、所有者はいつでも変えられるので、ここは分けなかった。
- 写真の一覧の SQL (`append_asset_visibility_filter`、`check_visible` の SQL 版) と、検索の索引に載せる「読める人」(`read_principals`・`visibility_payload`) も、所有者を mode に関係なく入れる。最初のコミット (3fd033f) ではここを mode のままにしていて `check_visible` と食い違い、u-r のファイルが所有者の検索と写真の一覧から外れていたので、同日に直した (`read_principals` は「狭すぎるとファイルが隠れる」側に倒さない決まり)。索引に載っている分は、次に索引し直すときに入る。
- FUSE のフォルダの一覧は、今までどおり「見えるものを並べる」(ghost traversal)。

### 確認

- `cargo test --lib` 603 件 (足したもの 2 件: FUSE で所有者は 000 のファイルが見え、open の確認 (Read) は通らず、他人には見えない / Web で所有者は 000 のファイルが見え、消せて、他人には見えない)。clippy 0 件。同日の追記で、写真の一覧の件数のテスト (SQL が `check_visible` と同じ規則か) と `read_principals` のテストを新しい規則に合わせた (605 件)。
- dev の実機 (release ビルドを入れて再起動): root が FUSE で `/_pa130` を作って `1001: [Read, Write]` を付け、uid 1001 で `locked.txt` を作って `chmod 000`。stat と一覧に出る・読むための open は EACCES・`chmod 600` で戻せて読める・もう一度 000 にしても unlink できる。確かめたあとフォルダは消した。

## PA-132 (low): カーネルの dentry / 属性キャッシュは全ユーザー共有なので、lookup・getattr の可視性の確認が TTL の間迂回される

マウントは `allow_other` で、カーネルは dentry と属性を全ユーザーで共有してキャッシュする。キャッシュから答えた lookup / getattr はこちらに届かないので、あるユーザーが名前を引いてから TTL (既定 1 秒) の間は、名前を当てた別のユーザーにも、見えないはずのファイルの存在・大きさ・時刻・所有者が見えた (中身は open で断るので読めない。一覧は opendir が絞るので出ない)。

| 何を変えたか | どこ |
| --- | --- |
| `util::ttl_for(inode)`: ACL で `*` に Read がある inode だけ `FS_ATTR_TTL_SECONDS` の間キャッシュさせ、ほかは TTL 0 (毎回問い合わせる)。inode だけで決め、問い合わせは足さない (下にあるもののおかげで全員に見えるフォルダもキャッシュしない側に倒れる) | `util.rs` |
| FUSE の entry / attr の返事 10 か所 (lookup・getattr・setattr・create・mknod・mkdir・symlink・link) を `ttl_for` にした | `vfs/attr.rs`、`vfs/dir.rs`、`vfs/file.rs`、`vfs/link.rs` |
| 例外 2 つ: 無認証の構成 (見る人は全員管理者で、何でも見えるので隠しても守るものが無い) と、新しい設定 `FS_ATTR_CACHE_PRIVATE=true` (マウントを使うユーザーが 1 人だけの構成向け) では、今までどおりキャッシュする | `util.rs`、`async-setup.sh`、`docs/settings-reference.toml` |

TTL 0 は安くない。dev で uid 1001 の非公開のファイル 500 件 (5 段の深さ) を測った (各 3 回):

| | TTL 1 (直す前) | TTL 0 (認証ありの構成で今こうなる) |
| --- | --- | --- |
| 500 件の lstat (1 回目) | 25〜28 ms | 120〜215 ms |
| すぐにもう 1 回 ×3 | 2 ms | 112〜182 ms |
| 同じパスの stat 2000 回 | 8 ms | 431〜470 ms |
| os.walk + lstat | 7〜8 ms | 122〜140 ms |

1 回の問い合わせは 40〜45 µs で、パスの段ごとに lookup が 1 回ずつ増える。SMB ではネットワークの往復がこれより大きいので差は縮むが、マウント上で git を使うような使い方では桁で遅くなる。漏れるのは名前を当てたときのメタデータだけなので、既定を安全側 (TTL 0) にしたうえで、1 人で使う構成が戻せる設定を付けた。remaining.md の W-1 (inode の LRU キャッシュ) が入れば、この分も安くなる。

### 確認

- `cargo test --lib` 604 件 (足したもの 1 件: 所有者だけ・特定のユーザーに Read・`*` に Write だけのときはキャッシュせず、`*` に Read のときだけキャッシュする)。clippy 0 件。`scripts/check-settings-registry.sh` OK。
- dev の実機: 上の表。TTL 0 の列は、無認証の例外を入れる前のビルドで測った (dev は無認証なので、今のビルドでは TTL 1 の列と同じ 27〜51 ms / 2〜3 ms / 8〜12 ms に戻ることも確かめた)。測った木は消した。

## PA-48 (medium): WebDAV が作る名前は validate_component_name を通っていない

`common/names.rs` は「名前を作る入口 (アップロード・mkdir・rename・公開共有・AI・WebDAV) は必ず `validate_component_name` を通す」と決めているが、WebDAV の PUT / MKCOL / COPY / MOVE は `normalize_dav_path` の「.」「..」「/」「NUL」しか見ていなかった。バックスラッシュ・制御文字・255 バイトを超える名前を作れ、FUSE は 1,024 バイトを超える名前でフォルダ全体の readdir が EIO になる。

| 何を変えたか | どこ |
| --- | --- |
| `resolve_parent` (呼ぶのは作る側の 3 か所だけ: 新しいファイルの PUT・MKCOL・COPY / MOVE の宛先) で `validate_component_name` を通し、違えば 400。既にある名前の読み書き・削除は `resolve_existing` なので、前に作られた名前も今までどおり扱える | `api/webdav.rs` |

### 確認

- `cargo test --lib` 605 件 (足したもの 1 件: バックスラッシュ・タブ・改行・256 バイトの名前は 400、普通の名前は親と名前が返る)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa48` を作り、`/dav/_pa48/` へのバックスラッシュ・タブ・256 バイトの名前の PUT と、バックスラッシュの名前の MKCOL がどれも 400 で、何もできていない (フォルダの PROPFIND は 207)。確かめたあとフォルダは消した。

段 6 はこれで全部済んだ。
