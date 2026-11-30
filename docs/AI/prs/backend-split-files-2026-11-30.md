# `api/files.rs` を責務ごとのディレクトリに分ける (2026-11-30)

Issue #13 の S6。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。振る舞いは変えていない。
分けるだけの段で、直しは混ぜていない。項目の名前も変えていない。

## 変えたこと

3,489 行の `src/api/files.rs` (plan の表の 3,425 行は数えた日のもの) を `src/api/files/mod.rs` と片にした。手は行の範囲で
片に切り出すだけで、関数の中は触っていない。型 (要求と答えの構造体、`DirSizes`) は `mod.rs` に残し、処理の関数と定数は片に
移した。片は `guard.rs` を除き `use super::*;` (下の「形の決め」)。

| ファイル | 行 | 中身 |
| --- | --- | --- |
| `mod.rs` | 165 | import・片の宣言と名前の引き上げ・型 (`LinkStatusResponse`・`InodeMetadataResponse`・`DirSizes`・`RelativeAssetQuery`・`ListChildrenQuery`・`UpdateFileRequest`・`RotateFileRequest`・`RotateFileResponse`・`ThumbnailQuery`・`CreateDirectoryRequest`・`UpdateAclRequest`・`RenameFileRequest`・`BatchMoveRequest`・`BatchCopyRequest`・`BatchCopyResponse`)・試験の宣言 |
| `size.rs` | 121 | 答えの inode の形と、フォルダの大きさの計算: `inode_for_response`・`inode_for_viewer`・`needs_recursive_size`・`recursive_sizes`・`DIR_SIZE_TTL`・`DIR_SIZE_CACHE_MAX` |
| `metadata.rs` | 159 | メタデータ: `metadata_response`・`get_link_status`・`get_metadata`・`get_metadata_by_uuid` |
| `guard.rs` | 106 | 利用者のバイトをアプリのオリジンで返すときの守り: `is_active_content_type`・`fetched_as_xslt`・`guard_user_content`・`guard_user_content_with`・`served_content_type`・`utf8_content_type` |
| `download.rs` | 274 | ダウンロード: `get_file_content`・`get_file_content_with_filename`・`RELATIVE_PATH_MAX_STEPS`・`relative_steps`・`resolve_relative_inode`・`get_file_relative_content`・`serve_file_content`・`get_file_thumbnail` |
| `archive.rs` | 171 | アーカイブの中: `list_archive_contents`・`detect_rom_type`・`get_archive_file_content` |
| `listing.rs` | 119 | 一覧: `resolve_visible_children`・`DEFAULT_CHILDREN_LIMIT`・`get_children`・`get_children_stream` |
| `save.rs` | 177 | 中身の書き換え: `json_content_slots`・`update_file_content`・`rotate_image_file` |
| `crud.rs` | 320 | 項目の作る・変える・消す: `create_directory`・`create_directory_as`・`clear_name_for_folder`・`update_acl`・`delete_file`・`delete_named_inode`・`MAX_BATCH_COPY_INOS`・`MAX_BATCH_MOVE_INOS`・`rename_file`・`rename_named_inode`・`batch_move_files`・`batch_copy_files` |
| `tests/` | 18 ファイル・1,894 | 元の `#[cfg(test)]` のモジュール 17 個を、名前を変えずに 1 つ 1 ファイルにした (字下げを 4 つ減らした)。`tests/mod.rs` は `use super::*;` とその宣言 |

plan の 5 つ (CRUD・一覧・ダウンロード・メタデータ・大きさの計算) に、コードにある群として、利用者のバイトの守り (`guard.rs`)・
アーカイブの中 (`archive.rs`)・中身の書き換え (`save.rs`) を足した。片の `download.rs` は `api::files::download` で、
`/download` の道の `api/download.rs` (`api::download`) とは別のモジュール。

形の決め:

- **私的な項目を片の間や試験で使うものは `pub(super)` にした。** 見える範囲は元の `api::files` とその子で、広げてはいない:
  `needs_recursive_size`・`recursive_sizes` (`listing.rs` が使う)、`RELATIVE_PATH_MAX_STEPS`・`DEFAULT_CHILDREN_LIMIT` (試験が使う)。
  使い手が同じ片にしかないもの (`metadata_response`・`utf8_content_type`・`resolve_visible_children`・`json_content_slots`・
  `clear_name_for_folder`・`DIR_SIZE_TTL`・`DIR_SIZE_CACHE_MAX`) は私的なまま。
- **`mod.rs` の引き上げは名指し。** ほかの場所が `files::…` で呼ぶ項目は、元の道と可視性のまま出した:
  `api/mod.rs` の道の 20 個の関数は `pub use`、`inode_for_response`・`inode_for_viewer` (`shares`・`upload.rs`)・`guard.rs` の 5 つ
  (`middleware.rs`・`pages.rs`・`webdav.rs`・`api/ai_chat.rs`)・`relative_steps` (`shares/walk.rs`)・`serve_file_content`
  (`api/download.rs`)・`create_directory_as`・`delete_named_inode`・`rename_named_inode` (`shares/write.rs`) は `pub(crate) use`。
  ほかの片が本番のコードで使う `pub(super)` の 2 つは `use size::{needs_recursive_size, recursive_sizes};`。
  試験だけが外から使うもの (`resolve_relative_inode`・`RELATIVE_PATH_MAX_STEPS`・`DEFAULT_CHILDREN_LIMIT`・`MAX_BATCH_COPY_INOS`・
  `MAX_BATCH_MOVE_INOS`) は `#[cfg(test)] use …;` にした。`MAX_BATCH_*` は `crud.rs` の中で `pub const` のまま (Rust のほかの場所は
  呼ばず、画面の試験が文字で読む)。どの片も名前が全部名指しで出るので、plan の私的なグロブは置いていない (置くと使われない
  import として clippy が落とす)。
- **`guard.rs` は `use super::*;` を持たない。** 中身は `axum::http::…` を全部道で書いていて親から何も使わず、置くと使われない
  import として clippy が落とした。
- **道を書き換えた。** 1 段深くなると `super::` が `api::files` を指すので、本番の `super::ApiState` (31 か所)・
  `super::editor_collab::collab_save_body_limit`・`super::BODY_LIMIT_FILE`・`super::util::write_denial` を `crate::api::…` にした。
  試験の `super::super::ApiState` (12 か所)・`super::super::BODY_LIMIT_FILE` (2 か所) も `crate::api::…` にした。どれも同じ項目。
- **試験の道が変わった。** S1 (`shares/tests/`) と同じ形で、試験の名前は `api::files::<モジュール>::*` から
  `api::files::tests::<モジュール>::*` になった (モジュールの名前と試験の名前は変わらない)。モジュールに付いていた `///`
  (`folder_size_viewer_tests` の SE-4、`deep_tree_tests` の SE-54) は `tests/mod.rs` の `mod` の行の上に移した。`#[cfg(test)]` は
  `mod tests;` の真上の行に置いた (`source_scan` の `only_for_tests` がこの形で試験のファイルを外す)。字下げを 4 つ減らした中に、
  複数行にまたがる文字列は無い (どの行も 4 つ以上の空白で始まり、`"` の数が奇数の行は無い)。
- **自分のソースを読む試験。** `children_paging_tests` の `shaping_an_inode_for_a_response_does_not_write` は
  `pub(crate) fn inode_for_response` の本体を読むので、読むファイルを `src/api/files/size.rs` にした。

### Issue #6 の上限の順

一括移動と一括コピーの数の上限 (a6d140b7 の `MAX_BATCH_MOVE_INOS`、SE-59 の `MAX_BATCH_COPY_INOS`) は、どちらも `crud.rs` の
`batch_move_files`・`batch_copy_files` の中で、行き先の確かめの後・項目の処理の前という元の順のまま。行の並びで確かめた:
各片から頭の `//!` と `use super::*;` と空行を除き、`pub(super) ` を外し、上の道の書き換えを戻したものは、元の行の範囲
(空行を除く) をつないだものと 1 字も違わない (8 片とも)。`mod.rs` も、足した宣言と引き上げの行と末尾の試験の宣言を除くと、
元の型の範囲をつないだものと同じ。試験の 17 ファイルは字下げを戻すと元のモジュールの中身と同じで、違うのは上の道の行だけ。
範囲の間に落ちた行は空行だけだった。`update_file_content` の本文を読む前の権利と大きさの確かめ (SR-88・SD-9) も、
`save.rs` の中で元の順のまま。

## 名前を名指す番人と道

- `src/lib.rs` の `mutable_statics` の `PROCESS_WIDE`: `("src/api/files.rs", "SLOTS")` を `("src/api/files/save.rs", "SLOTS")` にした
  (`json_content_slots` の `static`)。並びの位置は変わらない。
- 画面の試験 `src/hooks/__tests__/batchCopy.test.ts`: `backendSource('src/api/files.rs')` 2 つを `src/api/files/crud.rs` にした
  (`pub const MAX_BATCH_COPY_INOS`・`MAX_BATCH_MOVE_INOS` の行がある片)。`src/__tests__/backendSource.ts` の例の道も同じく直した。
- 散文の道: `src/hooks/batchCopy.ts` の 2 つ (`api/files/crud.rs`)・`src/utils/htmlPreviewSrcDoc.ts` と `api/shares/write.rs` の
  `get_file_relative_content` (`files/download.rs`)。どれもコメントで、コードは変わらない。

確かめたもの (触っていない):

- 画面がバックエンドのソースを読む道 (`backendSource(`) で `files.rs` を読むのは `batchCopy.test.ts` だけ。e2e には無い。
- ディレクトリを丸ごと読む番人 (`serve.rs` の `ranges_are_answered_by_serve_ranged`・`error.rs`・`page_text.rs`・`util.rs` の
  `is_visible`・`fsops` の書き手の番人・`public_share_access_tests`) は中身で判じ、ファイル名を名指さない。`api/files` の名前を
  名指す道の表 (`wopi.rs` の `api_source`・`disk_floor.rs`) にも入っていない。
- `common::deployment::tests::each_variable_is_read_in_one_file`: このファイルは環境変数を読まない。
- `core/src/logging.rs` の `source_tree_logs_through_tracing_not_the_console`: 数える表に `files.rs` の行は無く、分けた片にも
  `println!`・`eprintln!` は無い。その `///` の説明に `src/api/files.rs` (7z の試験) が残っているのは前からの古い記述で、rag-core は
  触っていない。`core/src/source_scan.rs` の `rust_sources` の説明の例 (`src/api/files.rs`) も例なので触っていない。
  `src/common/sevenz_fixtures/NOTICE` の「api/files.rs が試験で使う」も前から古い (7z の試験はもう無い) が、触っていない。
- `docs/AI_Chat.md` の `delete_and_announce` (`api/files.rs`) は、もうこのファイルに無い関数を指す前からの古い記述で、触っていない。
- `common/rom.rs`・`common/archive.rs` のコメントの `api::files::…` はモジュールの道で、そのまま正しい。
- `docs/AI/` の済んだ記録の `files.rs` は当時の記録なので触っていない。

## 確かめたこと

- `fn|struct|enum|const|static|type|trait|impl|mod` の名前: 元の 161 種は全部残り、増えたのは片の `mod` 9 個 (`tests` を含む) だけ (170 種)。
- 行の多重集合 (左右の空白を除き、空行を除いたもの) の差は、`mod` と `use` の行、名前の引き上げとその注釈、`#[cfg(test)]`、
  `pub(super)`、片の頭の `//!`、上の道の書き換え、試験のモジュールの開きと閉じの行だけ。
- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。1 回目は `guard.rs` の `use super::*;` が使われていない import として落ち、
  外した。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。S1〜S5 の記録と同じ数。
  `api::files::tests::` の試験 51 件 (元の 17 モジュールの属性の数と同じ) は、名前の前に `tests::` が付いたほかは分ける前と同じで、全部通る。
  道を直した `shaping_an_inode_for_a_response_does_not_write` と `lib.rs` の `mutable_statics` も通る。
- 画面: `vitest run src/hooks/__tests__/batchCopy.test.ts` (道を直したファイル): 6 件が通る。
