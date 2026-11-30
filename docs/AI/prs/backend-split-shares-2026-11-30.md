# `api/shares.rs` を責務ごとのディレクトリに分ける (2026-11-30)

Issue #13 の S1。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。振る舞いは変えていない。
分けるだけの段で、直しは混ぜていない。項目の名前も変えていない。

## 変えたこと

7,102 行の `src/api/shares.rs` を `src/api/shares/` にした。形は前例 (`api/photos/`・`stores/photo_store/`) と同じ:
型 (DTO) と、私的なフィールド・メソッドを持つ型の `impl` は `mod.rs` に残す。各片は `use super::*;`。`mod.rs` は片の名前を
**私的な**グロブ import (`use walk::*;`) で引き上げ、クレートのほかの場所が `shares::` で呼ぶ名前だけを、元と同じ可視性
(`pub(crate) use walk::{...}`) で名指しで出す。

| ファイル | 行 | 中身 |
| --- | --- | --- |
| `mod.rs` | 709 | import・`sharing_enabled`・DTO (`CreateShareRequest`・`ShareListing`・`PublicShareInfo`・`ShareNode`・`SharePhotoScope`・`ShareStreams`・`ShareEntry` ほか) と各 `impl`・`share_scope` (中身はそのまま)・`internal_router`・`public_router` |
| `links.rs` | 343 | リンクを作る・一覧・消す (`create_share`・`list_shares`・`list_all_shares`・`delete_share`)、数の上限とパスワードと使い回し (`ensure_share_quota`・`hash_requested_password`・`find_reusable_share`) |
| `album.rs` | 165 | アルバムの共有 (作る・一覧・アルバムと一緒に消す) |
| `page.rs` | 540 | 公開のページ (/share の HTML・info・パスワードの確かめ・フォルダの子)、公開の道の middleware 2 つ |
| `write.rs` | 367 | 書ける共有への書き込み (フォルダ・削除・名前の変更・ファイル) と分割アップロード |
| `walk.rs` | 716 | 共通の走査: 記録・門・cookie、アルバムの項目、パスや uuid を共有の範囲に絞る、見せる名前 |
| `photo.rs` | 451 | 共有の写真の見え方 (範囲・人物・顔) と公開の写真のイベントの流れ |
| `tests/` | 22 ファイル・3,820 | 元の `#[cfg(test)]` のモジュール 21 個を、名前を変えずに 1 つ 1 ファイルにした。`tests/mod.rs` は `use super::*;` とその宣言 |

plan の分け方の欄に無い `photo.rs` は、写真の見え方と流れ (約 450 行) をアルバムの共有の管理と分けたもの。
`share_scope` を `mod.rs` に置いたままにしたのは、そのフィールドと `mint` の私的さが境界で、片に入れると `ScopedShare` と
モジュールを広げることになるため。

片に移した私的な項目は `pub(super)` にした。元の見える範囲 (`shares` とその子) と同じで、広げてはいない。

## 名前を名指す番人と道

- `src/common/disk_floor.rs` の `the_writers_of_a_users_bytes_enter_the_floor`: `src/api/shares.rs` を
  `src/api/shares/write.rs` にした。`DiskFloor::enter` を呼ぶのは `create_public_share_directory` で、`write.rs` に入った。
- `tests/public_share_access_tests.rs` の `owner_impersonation_only_comes_from_a_scope_check`: `AuthUid` を作っていないかの
  走査は、`shares/` の直下の `.rs` 全部 (試験の `shares/tests/` を除く) を読む。`ScopedShare::mint(` の数え上げは
  `shares/mod.rs` の `mod share_scope {` から読む。
- `include_str!` の相対の道を 1 段深くした: `page.rs` の `deploy/content-security-policies.env`、
  `tests/share_similarity_groups_gate_tests.rs` の `photos/*.rs` 5 つ。
- `#[cfg(test)]` は `mod tests;` の真上の行に置いた。`source_scan` の `only_for_tests` がこの形で試験のファイルを外す。
- `upload.rs`・`files.rs` のコメントにある `shares.rs` は散文で、道として読まれないので直していない。

## 確かめたこと

- 分ける前後で `fn|struct|enum|const|static|type|trait|impl` の名前の集合が一致した (331 個)。
- 行の多重集合 (左の空白を除き並べたもの) の差は、`mod` と `use` の行、`pub(super)`、上の道の直し、片の頭の `//!` だけ。
- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。共有の試験は分ける前と同じ 97 件 (`api::shares::tests::*`)、
  道を直した番人 (`owner_impersonation_only_comes_from_a_scope_check`・`the_writers_of_a_users_bytes_enter_the_floor`・
  `the_share_page_and_caddy_send_the_same_policy`・`every_photo_listing_that_pages_the_photos_runs_in_the_gate`) も通る。
