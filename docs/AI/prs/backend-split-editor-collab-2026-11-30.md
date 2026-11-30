# `api/editor_collab.rs` を責務ごとのディレクトリに分ける (2026-11-30)

Issue #13 の S5。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。振る舞いは変えていない。
分けるだけの段で、直しは混ぜていない。項目の名前も変えていない。

## 変えたこと

3,518 行の `src/api/editor_collab.rs` を `src/api/editor_collab/mod.rs` と片にした。`editor_collab/` にはもとから
`text_merge.rs` があり (`mod.rs` を使わない形)、そのまま残した。手は行の範囲で片に切り出すだけで、関数の中は触っていない。
型 (構造体と列挙) は `mod.rs` に残し、型の隣の小さい `impl` (`CollabIdentity::of`・`EditorText` の `from_file`・`file_bytes`、
`CollabSessionInner` の `current_text`・`is_dirty`・`author`、`CollabManager` の `Default`) もそのまま置いた。
処理の `impl` と関数は片に移した。各片は `use super::*;`。

| ファイル | 行 | 中身 |
| --- | --- | --- |
| `mod.rs` | 457 | import・片の宣言と名前の引き上げ・上限の定数 (`SESSION_GRACE` から `ACCESS_RECHECK_INTERVAL`・`INTEGRATION_SLOTS`)・型と上の小さい `impl`・`collab_max_bytes` と試験の `test_limit`・断りの文 (`DOCUMENT_TOO_LARGE`・`DOCUMENT_NOT_TEXT`・`DOCUMENT_TOO_COMPLEX`・`UPDATE_NEEDS_MISSING_CONTENT`・`TOO_MANY_SESSIONS`)・`is_document_refusal`・`is_document_spoiled`・試験の宣言 |
| `table.rs` | 270 | セッションの表: `impl CollabManager` (`new`・`load_text_content`・`open_session`・`make_room`・`schedule_idle_cleanup`・`evict`・`existing_session`・`live_document`・`mark_saved`・`sync_from_disk`・`live_files`・`access_changed`・`disconnect_client`) |
| `session.rs` | 421 | 1 つのセッションの文書: `impl CollabSession` (`new` から `splice_document` まで)・`diff_splice` |
| `integrate.rs` | 121 | 更新の取り込み: `collab_state_max_bytes`・`check_document_size`・`integrate_blocking`・`integrate_updates` |
| `awareness.rs` | 165 | カーソルと在席: `now_ms`・`prune_stale_awareness`・`read_var_u64`・`write_var_u64`・`read_var_string`・`stamp_awareness`・`awareness_client_ids`・`craft_awareness_removal` |
| `socket.rs` | 409 | WS の処理: 受ける量の上限 (`RECEIVE_WINDOW`・`RECEIVE_MAX_MESSAGES`・`receive_max_bytes`・`ReceiveBudget`)・`SnapshotMessage`・`snapshot_json`・`collab_event_json`・閉じの番号 (`COLLAB_REVOKED_CLOSE_CODE`・`COLLAB_REFUSED_CLOSE_CODE`・`COLLAB_CLIENT_ID_IN_USE_CLOSE_CODE`)・`close_refused`・`close_revoked`・`error_json`・`send_bounded`・`send_json_message`・`handle_editor_socket`・`CLIENT_ID_IN_USE`・`EDITOR_WS_MAX_MESSAGE_BYTES`・`websocket_events` |
| `save.rs` | 141 | 保存: `collab_save_body_limit`・`save_document` |
| `access.rs` | 27 | 権限: `collab_denial`・`still_writable` |
| `events.rs` | 81 | 木のイベントへの追従: `follow_file_events`・`COLLAB_CATCH_UP_SETTLE`・`handle_access_event`・`handle_file_modified_event` |
| `text.rs` | 55 | ファイルのバイトから編集の文字へ: `editor_text_from_bytes`・`normalize_line_endings` |
| `tests.rs` | 1,439 | 元の `mod tests { … }` の中身 (字下げを 4 つ減らした) |

plan の 4 つ (セッションの表・WS の処理・保存・権限) に、コードにある群として、1 つのセッションの文書・更新の取り込み・
カーソルと在席・木のイベントへの追従・ファイルのバイトから編集の文字へ、を足した。

形の決め:

- **私的な項目を片の間で使うものは `pub(super)` にした。** 見える範囲は元の `api::editor_collab` とその子で、広げてはいない。
  型は `mod.rs` にあるので、フィールドは私的なまま (子から見える)。片に移したメソッドで、ほかの片や試験が呼ぶものは
  `pub(super)` にした: `CollabSession` の `new`・`opened_by`・`of_inode`・`footprint`・`client_id_held_by_another`・
  `connect_and_snapshot`・`resnapshot`・`disconnect_client`・`apply_doc_updates`・`merge_client_state`・
  `record_awareness_update`・`mark_saved`・`sync_disk_content`、`CollabManager` の `make_room`・`schedule_idle_cleanup`・
  `live_document`・`live_files`。関数と定数は `diff_splice`・`integrate.rs` の 4 つ・`awareness.rs` の 8 つ・
  `collab_denial`・`still_writable`・`editor_text_from_bytes`・`normalize_line_endings`・`RECEIVE_MAX_MESSAGES`・
  `receive_max_bytes`・`ReceiveBudget` (と `new`・`take`)・`snapshot_json`・`CLIENT_ID_IN_USE`・`EDITOR_WS_MAX_MESSAGE_BYTES`。
  `SnapshotMessage` は、`pub(super)` の `snapshot_json` が返す型なので、同じく `pub(super)` にした (私的なままだと
  `private_interfaces` の警告になる)。使い手が同じ片にしかないもの (`build_snapshot`・`apply_edits`・`splice_document`・
  `load_text_content`・`close_refused`・`close_revoked`・`send_bounded`・`handle_editor_socket` ほか) は私的なまま。
- **`mod.rs` の引き上げ。** ほかの場所が `editor_collab::…` で呼ぶ項目は、元の道と可視性のまま名指しで出した:
  `pub use socket::websocket_events;`・`pub use save::save_document;` (`api/mod.rs` の道)、
  `pub(crate) use save::collab_save_body_limit;` (`api/files.rs`)、`pub use events::follow_file_events;` (`app/workers.rs`)。
  `handle_access_event` を外から呼ぶのは `api/middleware.rs` の試験だけなので、`#[cfg(test)] pub use events::handle_access_event;`
  にした (`api` はクレートの私的なモジュールで、使われない `pub use` は clippy が落とす。S4 と同じ)。
  `handle_file_modified_event` は `events.rs` の中でしか呼ばれないので出していない (`events` の中では `pub` のまま)。
  `pub(super)` の項目をほかの片が本番のコードで使う片 (`access`・`awareness`・`integrate`・`socket`・`text`) は私的なグロブで
  引き上げた。`session` の `pub(super)` の関数は試験だけが外から使う `diff_splice` 1 つなので、`#[cfg(test)] use session::diff_splice;`
  と名指しにした。`table` はメソッドだけなのでグロブを置いていない。
- **道を 1 つ書き換えた。** `collab_denial` の `super::util::write_denial` は、1 段深くなると `editor_collab::util` を指すので、
  `crate::api::util::write_denial` にした (同じ関数)。
- **試験の道は変わらない。** `mod.rs` の末尾で `#[cfg(test)]` を `mod tests;` の真上の行に置いた (`source_scan` の
  `only_for_tests` がこの形で試験のファイルを外す)。試験の名前は `api::editor_collab::tests::*` のまま。
  `text_merge` の試験 (`api::editor_collab::text_merge::tests::*`) も変わらない。`test_limit` は `mod.rs` の中の
  `#[cfg(test)] mod test_limit { … }` のまま。字下げを 4 つ減らした中に、複数行にまたがる文字列は無い。
  `tests.rs` の `include_str!` (画面の `editorTextNormalization.json`) は 1 段深くなったので `../` を 1 つ足した。

### 46c の上限の順

このファイルは 193b8169 (46c) で上限の確かめを足したばかりなので、順が変わっていないことを行の並びで確かめた。
各片から頭の `//!` と `use super::*;` を除き、`pub(super) ` を外し、上の道の書き換えを戻したものは、元の行の範囲を
つないだものと 1 字も違わない (9 片とも)。`mod.rs` も、足した宣言の塊と末尾の試験の宣言を除くと元の 1〜226 行・278〜473 行と同じ。
`tests.rs` は字下げを戻すと元の 2079〜3517 行と同じで、違うのは `include_str!` の 1 行だけ。範囲の間に落ちた行は空行だけだった。
`check_document_size` の 3 つの確かめ・`integrate_updates` の取り込み前の検査と work limit・`apply_doc_updates` と
`merge_client_state` の `oversized` の確かめ・`ReceiveBudget::take`・`make_room` の数と大きさの上限・`save_document` の
本文を読む前の権利と大きさの確かめは、どれも 1 つの片の中で元の順のまま。

## 名前を名指す番人と道

- `src/lib.rs` の `mutable_statics` の `PROCESS_WIDE`: `("src/api/editor_collab.rs", "INTEGRATION_SLOTS")` を
  `("src/api/editor_collab/mod.rs", "INTEGRATION_SLOTS")` にした (上限の定数の塊と一緒に `mod.rs` に残した)。
- `core/src/logging.rs` の `source_tree_logs_through_tracing_not_the_console` (plan の一覧に無かったもの): 試験の `eprintln!` 1 つを
  数える行 `("src/api/editor_collab.rs", 1)` を `("src/api/editor_collab/tests.rs", 1)` に、その `///` の説明も同じく直した。
  並びの順 (`src/ai_chat/…` の後、`src/common/…` の前) は変わらない。
- 散文の道: `Cargo.toml` の yrs の注釈 (`api/editor_collab/integrate.rs`)・`src/fsops/actor.rs` の `author` の注釈
  (`editor_collab/mod.rs`)・`docs/sharing.md` のリンク (ディレクトリへ)・画面のコメント (`collabSession.ts` の閉じの番号 2 つは
  `editor_collab/socket.rs`、`Notice` は `editor_collab/mod.rs`、`CollaborativeMonacoEditor.tsx` の `EditorText` は
  `editor_collab/mod.rs`、`collabCursors.ts` の `stamp_awareness` は `editor_collab/awareness.rs`、
  `editorTextNormalization.test.ts` の `EditorText::from_file` は `editor_collab/mod.rs`)。どれもコメントで、コードは変わらない。

確かめたもの:

- 画面がバックエンドのソースを読む道 (`backendSource(`・`chatSource(`) に `editor_collab` は無い。画面の試験で
  `editor_collab` を名指すのは `editorTextNormalization.test.ts` のコメントだけで、試験は `editorTextNormalization.json` を読む
  (バックエンドの `tests.rs` も同じ JSON を読む)。
- ファイルの文字を最初の `#[cfg(test)]` で切る走査 (`ai_chat_store.rs`・`webdav_login.rs`・`rag_index_worker/child.rs`・
  `core/src/http.rs`・`chat/harness/src/guards.rs`) は、どれも決まったファイルか chat のクレートだけを読み、`editor_collab` を読まない。
  元のファイルは 400 行目 (`collab_max_bytes` の中) で切れていたが、そう切る走査は無かった。fs の番人は `production_lines`
  (`#[cfg(test)]` の項目だけを飛ばす) で読む。
- `common::deployment::tests::each_variable_is_read_in_one_file`: `FS_EDITOR_COLLAB_MAX_BYTES` を読むのは `mod.rs` の
  `collab_max_bytes` 1 か所のまま。
- `docs/AI/` の済んだ記録の `editor_collab.rs` は当時の記録なので触っていない。

## 確かめたこと

- `fn|struct|enum|const|static|type|trait|impl|mod` の名前: 元の 189 種は全部残り、増えたのは片の `mod` 9 個だけ (198 種)。
- 行の多重集合 (左右の空白を除き、空行を除いたもの) の差は、`mod` と `use` の行、名前の引き上げとその注釈、`#[cfg(test)]` 2 行、
  `pub(super)`、片の頭の `//!`、`write_denial` の道、`include_str!` の道、試験のモジュールの閉じの `}` だけ。
- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。1 回目は `handle_access_event` の `pub use` が使われていない
  import として落ち (本番のコードは呼ばない)、上の `#[cfg(test)]` の形にした。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。S1〜S4 の記録と同じ数。
  `api::editor_collab::` の試験 47 件 (元の `tests` 40・`text_merge::tests` 7、属性の数と同じ) は名前も分ける前と同じで、全部通る。
  `handle_access_event` を呼ぶ `api::middleware` の試験と、`lib.rs` の `mutable_statics` も通る。
- `cargo test -p rag-core --lib`: 330 件が全部通る (直した `logging::tests::source_tree_logs_through_tracing_not_the_console` を含む)。
- 画面: `vitest run editorTextNormalization.test.ts` (コメントを直したファイル): 13 件が通る。
