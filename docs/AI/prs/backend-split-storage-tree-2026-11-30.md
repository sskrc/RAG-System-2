# `storage/tree.rs` を責務ごとのディレクトリに分ける (2026-11-30)

Issue #13 の S7 の 1 つめ。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。振る舞いは変えていない。
分けるだけの段で、直しは混ぜていない。項目の名前も変えていない。

## 変えたこと

3,080 行の `src/storage/tree.rs` を `src/storage/tree/mod.rs` と片にした。手は行の範囲で片に切り出すだけで、関数の中は
触っていない。型 (`RichMetadataRow`・`TreeStore`・`MountKind`・`MountRow`・`ExternalEntry`) と型の隣の小さい `impl`
(`RichMetadataRow::describes`、`MountKind` の `as_str`・`parse`) は `mod.rs` に残した。`TreeStore` のメソッドは、元の
`// --- … ---` の節を単位に片の `impl TreeStore { … }` に移した。各片は `use super::*;`。

| ファイル | 行 | 中身 |
| --- | --- | --- |
| `mod.rs` | 259 | 頭の `//!`・import・片の宣言・`BoxError`・`BULK_CHUNK`・`join_path`・`placeholders`・`RichMetadataRow`・`VISIBILITY_REBUILD_BATCH`・`TreeStore` と、`reader`・`writer`・`new`・`set_next_inode`・値の変換 (`kind_to_int`・`int_to_kind`・`time_to_int`・`int_to_time`)・`MountKind`・`MountRow`・`ExternalEntry`・試験の宣言 |
| `rows.rs` | 327 | inode の行: `load_inodes`・`load_inode` (元の「Bulk loading」)・`save_inode_in` (ACL と xattr は差分で書く)・`update_inode_in` |
| `entries.rs` | 227 | 書き込みの中の `dir_entries` と `inode_paths`: `entry_child`・`paths_of`・`parents_of`・`insert_subtree_paths`・`delete_subtree_paths`・`touch`・`unlink_entry_in`・`names_of`・`entries_of`・`kind_of`・`delete_inode_row`・`rename_in` (元の「Tree helpers」)・`link_child_in` |
| `visibility.rs` | 239 | 可視性の集合: `compute_visibility` から `write_visibility` まで (元の「Visibility helpers」、`announce_visibility`・`announce_visibility_to`・`verify_visibility`・`rebuild_visibility`・`rebuild_visibility_in`・`folders_deepest_first` を含む)・`folder_chain_below`・`is_visible_via_descendants` (元の「Descendant visibility」) |
| `mounts.rs` | 218 | 外部のマウントの同期の問い合わせ: `list_mounts`・`create_mount`・`place_mount`・`inodes_of_mount`・`count_mount_inodes`・`remove_mount_row`・`mount_cursor`・`set_mount_cursor`・`record_external_in`・`record_external`・`external_entry`・`external_by_key` (元の 4 つの `impl` をそのまま) |
| `sizes.rs` | 122 | フォルダの大きさ: `recursive_sizes_filtered` (元の `impl` をそのまま)・`get_recursive_size`・`get_recursive_sizes`・`get_recursive_sizes_visible_to` |
| `inodes.rs` | 159 | inode の読み・作り・変え: `get_inode`・`get_inode_by_uuid`・`get_inodes`・`save_inode`・`update_inode`・`list_nameless_inodes`・`list_waiting_external_inodes`・`create_linked_inode`・`create_linked_external`・`create_linked`・`remove_inode` |
| `names.rs` | 257 | 木の操作 (フォルダの名前): `detach_name`・`link_child`・`link_existing_child`・`lookup`・`readdir`・`unlink_child`・`unlink_child_if`・`remove_empty_directory`・`rename_entry`・`rename_entry_if` (元の「Directory tree」)・`get_children_metadata` (元の「Bulk retrieval」) |
| `paths.rs` | 80 | パスの解決: `full_path`・`uuid_is_named`・`get_path`・`get_path_below` |
| `attributes.rs` | 62 | 属性の隣に置くもの: `get_content_writer`・`note_content_writer`・`get_rich_metadata`・`set_rich_metadata` (元の「Rich metadata」) |
| `numbers.rs` | 114 | inode の番号と、全部のファイルの走査: `next_inode`・`list_blob_ids`・`list_descendant_files`・`list_file_inos_after` (元の「Inode numbers」) |
| `tests.rs` | 1,076 | 元の `mod tests { … }` の中身 (字下げを 4 つ減らした) |

plan の 4 つ (木の操作・パスの解決・ACL・外部のマウントの同期の問い合わせ) は、それぞれ `names.rs`・`paths.rs`・
`rows.rs` (ACL の行を書く) と `visibility.rs` (ACL から決まる集合)・`mounts.rs` にあたる。コードにある群として、
`entries.rs`・`inodes.rs`・`sizes.rs`・`attributes.rs`・`numbers.rs` を足した。

形の決め:

- **書き込みの接続は `mod.rs` から動かしていない。** `reader()`・`writer()` (`#[track_caller]` も) は `mod.rs` の
  `impl TreeStore` に私的なまま置いた。Rust の私的な項目は定義したモジュールの子孫から見えるので、片のメソッドも試験も
  元のまま呼べて、見える範囲は広がっていない (vfs-fsevent-sqlite-writer の不変条件。photo_store と同じやり方)。
  どのメソッドも、書き込みのトランザクションは元のとおり `begin_write` で、片の中で順は変わらない。
- **私的な項目を片の間や試験で使うものは `pub(super)` にした。** 見える範囲は元の `storage::tree` とその子で、広げてはいない:
  `entries.rs` の `entry_child`・`parents_of`・`unlink_entry_in`・`names_of`・`entries_of`・`kind_of`・`delete_inode_row`・
  `rename_in`・`link_child_in`、`rows.rs` の `load_inodes`・`load_inode`・`save_inode_in`・`update_inode_in`、
  `visibility.rs` の `visibility_after_naming`・`visibility_after_change`・`announce_visibility`・`rebuild_visibility_in`
  (試験が呼ぶ)、`mounts.rs` の `record_external_in`。使い手が同じ片にしかないもの (`paths_of`・`insert_subtree_paths`・
  `delete_subtree_paths`・`touch`・`compute_visibility`・`stored_visibility`・`principals_of`・`folders_deepest_first`・
  `write_visibility`・`create_linked`・`recursive_sizes_filtered`) は私的なまま。
- **小さい自由な関数と定数は `mod.rs` に残した。** `join_path` (`entries.rs` が使う)・`placeholders` と `BULK_CHUNK`
  (`rows.rs`)・`VISIBILITY_REBUILD_BATCH` (`visibility.rs`) は元の頭の位置のままで、私的なまま子から見える。
- **`mod.rs` に名前の引き上げは無い。** 片はどれも `TreeStore` のメソッドだけを持つ (自由な関数も型も出さない) ので、
  グロブも名指しの `use` も置いていない (S5 の `table` と同じ。置くと使われない import として clippy が落とす)。
  外から見える道 (`storage::tree::TreeStore` ほか) は変わらない。
- **`impl TreeStore` を分けた。** 元は大きい `impl` が 2 つ (91〜919 行・1245〜1996 行) と小さい `impl` が 5 つ。
  大きい 2 つを節で切ったので、片の頭と末尾に `impl TreeStore {` と `}` の行が足されている。小さい 5 つ
  (`mounts.rs` の 4 つと `sizes.rs` の 1 つ) はそのまま移した。
- **試験の道は変わらない。** `mod.rs` の末尾で `#[cfg(test)]` を `mod tests;` の真上の行に置いた (`source_scan` の
  `only_for_tests` がこの形で試験のファイルを外す)。試験の名前は `storage::tree::tests::*` のまま。字下げを 4 つ減らした中に、
  複数行にまたがる文字列は無い (どの行も 4 つ以上の空白で始まり、`"` の数が奇数の行は無い)。試験は自分のソースを読まない。

### 行の並び

各片から頭の `//!` と `use super::*;` と足した `impl TreeStore {`・`}` を除き、`pub(super) ` を外したものは、元の行の範囲を
順につないだものと 1 字も違わない (10 片とも)。範囲は `mod.rs` が 1〜192・920〜960・1119〜1128 行、`rows.rs` が 193〜313・
703〜899 行、`entries.rs` が 315〜515・901〜918 行、`visibility.rs` が 517〜702・1693〜1737 行、`mounts.rs` が 962〜1118・
1130〜1184 行、`sizes.rs` が 1187〜1243・1937〜1994 行、`inodes.rs` が 1245〜1384・1435〜1447 行、`names.rs` が 1386〜1433・
1449〜1617・1903〜1935 行、`paths.rs` が 1619〜1691 行、`attributes.rs` が 1739〜1793 行、`numbers.rs` が 1795〜1901 行、
`tests.rs` が 2004〜3079 行 (字下げを戻すと同じ)。範囲の間に落ちた行は、空行と、閉じた 2 つの大きい `impl` の `}`
(919・1996 行)・`mod tests {` とその `}` だけ。SE-54 の深さの確かめ (`rename_in` の中で書く前に測る)・SE-19 の
「名前が許した inode を指すか」の確かめ (`unlink_child_if`・`remove_empty_directory`・`rename_entry_if`) は、
1 つのメソッドの中で元の順のまま。

## 名前を名指す番人と道

- `core/src/metadata.rs` の `save_inode_sites` (rag-core の試験。fs の試験では走らない):
  - `save_inode_is_only_called_where_inodes_are_made` の `ALLOWED`: `"src/storage/tree.rs"` を `"src/storage/tree/mod.rs"` にした。
    本番のコードで `.save_inode(` を呼ぶのは `TreeStore::new` (根の inode を作る) の 1 か所で、`new` は `mod.rs` に残した。
  - `names_are_taken_out_and_moved_only_as_an_authorized_inode` の `ALLOWED`: `"src/storage/tree.rs"` を
    `"src/storage/tree/names.rs"` にした。名前で外す・動かす形 (`unlink_child`・`rename_entry`) を定義する片。分ける前から、
    木の本番のコードに `.unlink_child(`・`.rename_entry(` を呼ぶ行は無く、この行は何も許していなかった (試験の中の呼び出しは
    `only_for_tests` で外れる)。行を消さず、定義する片に向け直しただけ。
- 散文の道: `docs/backends.md` の `TreeStore` のリンク (ディレクトリの `mod.rs` へ)・`docs/fm-audio.md` と画面の
  `FmMusic/companions.ts` のコメントの `entry_child` (`storage/tree/entries.rs`)。どれも文で、コードは変わらない。

確かめたもの (触っていない):

- 画面がバックエンドのソースを読む道 (`backendSource(`・`chatSource(`) に `storage/tree` は無い。e2e にも無い。
- `src/storage/` を頭で比べる走査 (`fsops/mod.rs` の `HOME`・`storage/local_read.rs`) は、新しいディレクトリもそのまま含む。
- `src/lib.rs` の `mutable_statics`: このファイルに `static` は無い。`common::deployment::tests::each_variable_is_read_in_one_file`:
  このファイルは環境変数を読まない。`core/src/logging.rs` の `source_tree_logs_through_tracing_not_the_console`: 数える表に
  `tree.rs` の行は無く、片にも `println!`・`eprintln!` は無い。`chat/harness/src/guards.rs`・`src/common/disk_floor.rs` は
  このファイルを名指さない。
- `docs/AI/` の済んだ記録の `tree.rs` は当時の記録なので触っていない。

## 確かめたこと

- `fn|struct|enum|const|static|type|trait|impl|mod` の名前: 元の 154 種は全部残り、増えたのは片の `mod` 10 個だけ (164 種)。
  `impl TreeStore` の数は 7 から 15 になった (上の分けた `impl`)。
- 行の多重集合 (左右の空白を除き、空行を除いたもの) の差は、`mod` と `use` の行、`#[cfg(test)]` の後の `mod tests;`、
  `pub(super)`、片の頭の `//!`、足した `impl TreeStore {` 8 行と `}` (閉じの差し引き 7 行)、試験のモジュールの開きの行だけ。
- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。S1〜S6 の記録と同じ数。
  `storage::tree::tests::` の試験 38 件 (元の `#[test]` の属性の数と同じ) は名前も分ける前と同じで、全部通る。
- `cargo test -p rag-core --lib`: 330 件が全部通る (道を直した `metadata::save_inode_sites` の 2 つを含む)。
