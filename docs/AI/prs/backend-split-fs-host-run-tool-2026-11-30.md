# `fs_host.rs` の `run_tool` を道具ごとのメソッドに分ける (2026-11-30)

Issue #13 の S2。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。振る舞いは変えていない。
分けるだけの段で、直しは混ぜていない。項目の名前も変えていない。

## 変えたこと

`src/ai_chat/fs_host.rs` の `FsHost::run_tool` (567 行) は、`FileTool` の `match` の腕に、どの道具の処理もそのまま
書いていた。中身のある腕 12 個を、`FsHost` の私的な `async fn` メソッドにした。`run_tool` は 30 行の振り分けになった。
メソッドの名前は `run_<道具の名前>` で、`run_tool` のすぐ後ろに `match` の順で並べた。
道具の名前そのまま (`create_directory` ほか) にしなかったのは、`self.create_directory(` が番人
`fsops::tests::the_tree_changes_only_through_file_ops` の `\.create_directory\(` (木を変える呼び出しは `FileOps` を通す) に
当たるため。1 つだけ名前を変えずに、12 個とも同じ形にした。

| メソッド | 行 | 元の腕 |
| --- | --- | --- |
| `run_search_files` | 80 | `FileTool::SearchFiles` |
| `run_list_files` | 22 | `FileTool::ListFiles` |
| `run_read_file` | 53 | `FileTool::ReadFile` |
| `run_open_original_file` | 56 | `FileTool::OpenOriginalFile` |
| `run_inspect_file` | 32 | `FileTool::InspectFile` |
| `run_edit_file_replace` | 52 | `FileTool::EditFileReplace` |
| `run_edit_file_lines` | 34 | `FileTool::EditFileLines` |
| `run_write_file` | 86 | `FileTool::WriteFile` |
| `run_move_file` | 36 | `FileTool::MoveFile` |
| `run_create_directory` | 38 | `FileTool::CreateDirectory` |
| `run_delete_file` | 26 | `FileTool::DeleteFile` |
| `run_present_files` | 74 | `FileTool::PresentFiles` |

形の決め:

- どのメソッドも `(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError>` で、`run_tool` と同じ型を返す。
  腕の中の `?`・`return Err(..)`・`return Ok(..)`・`return edit_error_outcome(..)` は、意味を変えずにそのまま動く。
- `run_tool` が `match` の前に作っていた束縛 (`state`・`uid`・`turn`・`language`・`session`) は、各メソッドの頭に
  同じ文で写した。使うものだけを写した (`session` と、それを作る `turn` は 4 つ、`language` は `run_open_original_file` だけ)。
  元の `OpenOriginalFile` の腕の `self.row.as_deref()` は、メソッドなのでそのまま読める。
- 1 行の腕 (`SearchRag`・`CopyToChat`・`ListChatFiles`・`GrepFiles`・`PhotoSearch`・`SaveChatFiles`) は、もともと
  振り分けだけなので `run_tool` に残した。`run_tool` の頭の束縛と `let _ = (language, selected_parent_path);` も触っていない。
- ファイルは分けなかった (1,554 行から 1,627 行、うち試験 約 420)。腕の中の `super::chat_files::…` などの道が 1 段深くなるのと、
  試験 `the_frontend_table_of_the_files_tools_is_generated` が作る `fileTools.generated.ts` の頭に
  `apps/backend-rs/src/ai_chat/fs_host.rs` の道を書いているためで、分けると生成物まで変わる。

## 名前を名指す番人と道

ファイルを動かしていないので、道を直したものは無い。確かめたもの:

- `fs_host.rs`・`ai_chat/fs_host` の道を書いているのは、上の生成の試験の文字だけ。
- `src/lib.rs` の `chat_files_of_the_server` の `FILES` は名前 `fs_host` のままで合う。
- `run_tool` を名指すのは `fs_host.rs` の中の呼び手 2 つ (`HostTools::call` と試験用の `run_file_tool`) だけ。
  `run_tool` の中身を読む走査は無い。
- 呼び出しの名前で当たる番人: `fsops::tests::the_tree_changes_only_through_file_ops` は `.create_directory(` などを
  `FileOps` の外で呼ぶ行を探す。メソッドの名前を `run_` で始めたのはこのため (上)。番人は変えていない。

## 確かめたこと

- `fn|struct|enum|const|static|type|trait|impl` の名前の集合: 元の 63 個は全部残り、増えたのは新しいメソッド 12 個だけ (75 個)。
- 腕ごとの突き合わせ: 元の腕の中身 (左の空白を除いた行の並び) と、新しいメソッドの頭の束縛を除いた中身が、12 個とも同じ並びで一致した
  (計 528 行)。腕の中に複数行にまたがる文字列は無く、字下げを 4 つ減らしても文字列は変わらない。
- 行の多重集合の差は、`FileTool::X => {` と `self.run_x(call, step).await,` の入れ替え、メソッドの `///` と頭の行、写した束縛だけ。
- `cargo clippy --workspace --all-targets -- -D warnings`: 0 件。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。S1 のときと同じ数。
  初めの名前 (`create_directory` ほか) のときは、上の番人 `the_tree_changes_only_through_file_ops` が 1 件落ちた。名前を `run_` で始めて通した。
