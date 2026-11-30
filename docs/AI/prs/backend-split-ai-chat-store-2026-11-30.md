# `stores/ai_chat_store.rs` を責務ごとのディレクトリに分ける (2026-11-30)

Issue #13 の S7 の 3 つめ (最後)。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。前の 2 つは
`backend-split-storage-tree-2026-11-30.md`・`backend-split-webdav-2026-11-30.md`。振る舞いは変えていない。分けるだけの段で、
直しは混ぜていない。項目の名前も変えていない。

## 変えたこと

2,900 行の `src/stores/ai_chat_store.rs` (plan の表と Issue の 2,361 行は数えた日のもの。今日の版の記録 472ba579 までで増えた)
を `src/stores/ai_chat_store/mod.rs` と片にした。`ai_chat_store/` にはもとから `canvas.rs`・`memories.rs`・`schedules.rs`・
`preferences.rs` があり (`mod.rs` を使わない形)、そのまま残した (中身も道も変わらない)。手は行の範囲で片に切り出すだけで、
関数の中は触っていない。`AiChatStore` のメソッドは、元の `// ----` の節を単位に片の `impl AiChatStore { … }` に移した。
各片は `use super::*;`。

| ファイル | 行 | 中身 |
| --- | --- | --- |
| `mod.rs` | 510 | 頭の `//!`・import・もとからの 4 つの子の宣言と名前の出し・上限の定数・型 (`CameraWordsRemoval`・`StoredAttachment`・`SessionFile`・`ChatMessage`・`ShownMessage`・`PromptEntry`・`MessageCompletion`・`ThinkingSummary`・`SessionPatch`・`AiChatStore`・`ChatSearchHit`・`PendingTake`) と小さい `impl`・片が共に使う手伝い (`index_message_text`・`search_snippet`・`on_line!`・`m_on_line!`・`set_line_aside_from`・`refuse_while_written`・`new_id`・`clamp_chars`・`is_empty_assistant`・`json_column`・`parse_json_column`・`preview_of`・`SESSION_COLUMNS`・`map_session`・`MESSAGE_COLUMNS`・`map_message`・`shown_file_rows`・`thinking_tail`)・新しい片の宣言・`writer`・`reader`・`database`・`new`・試験の宣言 |
| `sessions.rs` | 252 | 会話 (元の「Sessions」): `list_sessions`・`get_session`・`set_session_unread`・`session_exists`・`create_session`・`update_session`・`set_auto_title`・`replace_auto_title`・`set_context_usage`・`delete_session`・`delete_empty_sessions`・`prune_sessions` |
| `messages.rs` | 401 | 発言の読み (元の「Messages」の前半): `list_messages`・`list_visible_page`・`fill_versions`・`version_target`・`switch_version`・`session_shows_file`・`get_owned_message`・`attach`・`history_for_prompt`・`shown_tail`・`session_has_read`・`mark_session_read` |
| `append.rs` | 358 | ターンが書く行 (元の「Messages」の後半): `append_message`・`append_version`・`append_in`・`finish_message`・`append_transcript`・`transcript_for_prompt`・`set_message_row`・`get_message`・`has_visible_messages`・`truncate_from` |
| `search.rs` | 106 | 会話をまたぐ検索 (元の「Search across conversations」): `search_messages`・`backfill_search_index` |
| `cards.rs` | 193 | 承認のカードと道具の記録 (元の「Approval cards」): `pending_operations_since`・`put_pending_operation`・`take_pending_operation`・`settle_trace_card`・`message_holding_card` |
| `running.rs` | 60 | 走っているターン: `begin_running_turn`・`attach_running_turn`・`end_running_turn`・`running_turns`・`sweep_orphan_streaming` |
| `attachments.rs` | 313 | 添付 (元の「Attachments」): `add_attachment` から `set_server_file` まで (`insert_attachment`・`list_session_files`・`remove_camera_words`・`get_attachment`・`find_attachment`・`attachment_id_in_session` を含む)・`attachment_bytes_of` (元の `impl` をそのまま) |
| `tests.rs` | 767 | 元の `mod tests { … }` の中身 (字下げを 4 つ減らした) |

plan の 5 つ (会話・発言・添付・道具の記録・メモリー) は、`sessions.rs`・`messages.rs` と `append.rs`・`attachments.rs`・
`cards.rs` (承認のカードと、決めを道具の記録に書く `settle_trace_card`)・もとからの `memories.rs` にあたる。コードにある群として、
`search.rs`・`running.rs` を足した。元の「Messages」の節は 746 行あったので、読む側 (版を含む) と書く側に分けた。

形の決め:

- **書き込みの接続は `mod.rs` から動かしていない。** `writer()`・`reader()` (`#[track_caller]` も) は `mod.rs` の
  `impl AiChatStore` に私的なまま置いた。片のメソッドも試験も元のまま呼べて、見える範囲は広がっていない
  (vfs-fsevent-sqlite-writer の不変条件。tree と photo_store と同じやり方)。どのメソッドも、書き込みの
  トランザクションは元のとおり `begin_write` で、片の中で順は変わらない。
- **`pub(super)` は 1 つも要らなかった。** 私的なメソッド (`fill_versions`・`attach`・`append_in`・`insert_attachment`) は、
  どれも呼び手と同じ片にある。片が共に使う自由な関数・定数・型は `mod.rs` に残したので、私的なまま子から見える。
  片はどれも `AiChatStore` のメソッドだけを持つので、`mod.rs` に名前の引き上げは無い (外から見える道は変わらない)。
- **新しい片の宣言は `on_line!` の後ろに置いた。** `macro_rules!` は書いた所より後ろで宣言した子のモジュールにしか
  見えない。`on_line!`・`m_on_line!` を使う片 (`messages.rs`・`append.rs`・`search.rs`・`cards.rs`) があるので、
  宣言は手伝いの後 (`thinking_tail` の後、`impl AiChatStore` の前) に 1 行の注釈と一緒に置いた。もとからの 4 つの子の宣言は
  元の位置 (頭の import の後) のまま。
- **`impl AiChatStore` を分けた。** 元は大きい `impl` が 1 つ (475〜2117 行) と小さい `impl` が 1 つ。大きい方を節で
  切ったので、片の頭と末尾に `impl AiChatStore {` と `}` の行が足されている。小さい方 (`attachment_bytes_of`) は
  `attachments.rs` にそのまま移した。
- **試験の道は変わらない。** `mod.rs` の末尾で `#[cfg(test)]` を `mod tests;` の真上の行に置いた (`source_scan` の
  `only_for_tests` がこの形で試験のファイルを外す)。試験の名前は `stores::ai_chat_store::tests::*` のまま。字下げを 4 つ減らした
  中に、複数行にまたがる文字列は無い (行の頭が文字列の中にある行は無い)。

### 会話として読む SQL と番人 (472ba579)

今日の版の記録 (`stashed_in`・`fork_of`) で入った `on_line!`・`m_on_line!` と `set_line_aside_from`・`refuse_while_written` は、
`mod.rs` の元の位置に 1 字も変えずに残した。それを使う SQL もメソッドの中で変わっていない。

番人 `every_line_reader_says_so` (試験) は、ファイルを最初の `#[cfg(test)]` までで切り、関数の頭
(`\n    pub fn `・`\n    fn `・`\nfn `) で区切って、`ai_chat_messages` を読むのに `on_line!()` も `stashed_in IS NULL` も無い関数を
探す。読むファイルの表 `["ai_chat_store.rs", "ai_chat_store/canvas.rs"]` を、元の `ai_chat_store.rs` の中身が入った 8 つ
(`mod.rs` と 7 つの片) と `canvas.rs` にした。番人の中身 (切り方・区切り・`EVERY_ROW` の表・判定) は変えていない。

- 片に `pub(super) fn` を足していないので、関数の頭の区切りは元のまま当たる (`pub(super) fn` は 3 つの区切りのどれにも
  当たらず、前の関数に混ざるところだった)。
- 番人の区切りと判定を Python で写して、分ける前の 2 ファイルと分けた後の 9 ファイルにかけた。80 個の関数のそれぞれの
  (名前・`ai_chat_messages` を読むか・線を守るか) は、分ける前と後で全部同じだった。違うのは関数の切れ目の後ろに付く
  ファイルの境目だけで、そこに SQL は無い。
- もとからの `memories.rs`・`schedules.rs`・`preferences.rs` は、元の番人も読んでいなかったので、表に足していない。
  `ai_chat_store/` に `ai_chat_messages` を読む片を足すときは、この表にも足す。

### 行の並び

各片から頭の `//!` と `use super::*;` と足した `impl AiChatStore {`・`}` を除いたものは、元の行の範囲をつないだものと
1 字も違わない (7 片とも)。範囲は `mod.rs` が 1〜497 行 (473 行の後に片の宣言の塊を足した)、`sessions.rs` が 499〜743 行、
`messages.rs` が 745〜1137 行、`append.rs` が 1139〜1489 行、`search.rs` が 1491〜1590 行、`cards.rs` が 1592〜1777 行、
`running.rs` が 1779〜1831 行、`attachments.rs` が 1833〜2116 行と 2119〜2139 行、`tests.rs` が 2143〜2899 行 (字下げを戻すと、
番人の表の行のほかは同じ)。範囲の間に落ちた行は、空行と、閉じた大きい `impl` の `}` (2117 行)・`mod tests {` とその `}` だけ。
版を作る (`append_version`→`append_in` の中の `set_line_aside_from`)・版を選ぶ (`switch_version`)・カードの上限 (SR-65)・
添付の持ち主の確かめは、どれも 1 つの片の中で元の順のまま。

## 名前を名指す番人と道

- `tests.rs` の `every_line_reader_says_so`: 上のとおり、読むファイルの表を新しいファイルにした。

確かめたもの (触っていない):

- ほかのファイルからこのファイルを道で読む番人は無い (`ai_chat_store.rs` を名指すのは、この番人だけだった)。画面
  (`backendSource(`・`chatSource(`)・e2e にも無い。`docs/*.md` (`docs/AI/` の外) にも無い。
- `src/lib.rs` の `mutable_statics`・`common::deployment::tests::each_variable_is_read_in_one_file`・`core/src/logging.rs` の
  `eprintln!` の数の表・`src/common/disk_floor.rs`・`chat/harness/src/guards.rs` は、このファイルを名指さない。このファイルに
  `static` も環境変数の読みも `println!`・`eprintln!` も無い。
- もとからの 4 つの子 (`use super::{new_id, AiChatStore, StoreResult}` ほか) は、`mod.rs` の同じ名前を引くので変わらない。
- `docs/AI/` の済んだ記録の `ai_chat_store.rs` は当時の記録なので触っていない。

## 確かめたこと

- `fn|struct|enum|const|static|type|trait|impl|mod` の名前: 元の 145 種は全部残り、増えたのは片の `mod` 7 個だけ (152 種)。
  `impl AiChatStore` の数は 2 から 9 になった (上の分けた `impl`)。
- 行の多重集合 (左右の空白を除き、空行を除いたもの) の差は、`mod` の行・`mod tests;`・`use super::*;`・片の頭の `//!`・
  片の宣言の注釈 1 行・足した `impl AiChatStore {` 7 行と `}` (閉じの差し引き 6 行)・試験のモジュールの開きの行・番人の表の行だけ。
- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。S1〜S7 の記録と同じ数。
  `stores::ai_chat_store::tests::` の試験 24 件 (元の属性の数と同じ。表を直した `every_line_reader_says_so` を含む) は名前も
  分ける前と同じで、全部通る。もとからの子 (`canvas`・`memories`・`schedules`・`preferences`) の試験も通る。
