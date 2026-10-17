# docs/backends.md の制限の表を今の形に合わせた (段 S16c、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 S16 (方針の「複数バックエンド」の 5)。

ホストのフォルダと Google Drive のマウントの制限の表には、段 S12 より前の制限が残っていた。「FUSE からの名前の操作は EROFS」である。今の制限を、コードと試験で確かめ直して書いた。

## 変えたこと

- ホストのフォルダの制限の表:
  - 「FUSE からの名前の操作は EROFS」を消した。段 S12a から、FUSE の mkdir・削除・名前の変更は FileOps を通り、ホストのフォルダでもできる (`fsops::names` の試験 `the_mounts_names_change_a_host_folder` が、作成・移動・削除がホストに届くことを確かめている)。
  - 作れないものを分けて書いた: symlink と特殊ファイルは EROFS、ハードリンクは EPERM、マウントをまたぐハードリンクは EXDEV (同じ試験)。
- Drive の制限の表:
  - 同じ行を消した。
  - 「つながらない間は写しの無いファイルを読めない、一覧は出る」を足した (段 S14 の dev の確認で、偽の資格情報のとき一覧は 200 だった)。
  - 「FUSE からはファイルを作れず書けないが、フォルダの作成・名前の変更・削除はできる」にした。作成と書き込みと truncate を断るのは `Sources::create_empty_file`・`open`・`truncate` で、名前の操作は Drive でも `Sources` が行う。
- 「持ち主と ACL」の節に、ファイルごとの ACL・chmod・chown が外部のファイルにも効き、木の行に持つことを書いた (`fsops::attributes` はマウントで分けない)。

コードは変えていない。
