# チャットの道具の呼び出しは、書き終わるまで画面に出なかった (Issue #32、2026-12-11)

方針は plan `chat-tool-drafts-all-2026-12-11.md`、変えたものは prs `chat-tool-drafts-all-2026-12-11.md`。

## 報告 (Issue #32)

> 全てのツールにおいて、確定してから表示を出すのではなく、ツールの中を書いている最中でも、UI にはツールを呼び出している旨の記載をかく。
> またデザインツールなどではファイル編集と同様に何行を書いたかみたいなものをだす。そうしないとユーザーは心配になる

## 事実

- 書いている最中の表示 (`tool_draft`) の仕組みは前からある。AI-Router の `llm-wire` (`tool_draft.rs`) が、流れてくる引数の
  断片を数え (`DraftScan`: 行数・バイト数・`target`/`path`/`file` の値)、呼び手が名前を挙げた道具 (`Drafted`) の呼び出しだけを
  `ToolDraft` として返す。断片が 1 つでも来れば出る (道具の名前でなく引数の断片で出す)。Anthropic の形では、挙げた道具に
  `eager_input_streaming` を付けて引数を流させる。
- ここ (ハーネス) が挙げていたのは、アプリが `HostToolSpec::drafts: true` と言った道具だけ。言っていたのは `FsHost` の
  本文を書く 3 つ (`write_file`・`edit_file_replace`・`edit_file_lines`) だけ (`fs_host.rs` の `drafts: facts.role == Role::EditsText`)。
- そのため、`design_create`・`design_update` (HTML を丸ごと引数に書く)・`run_code` (コード)・表の道具・ブラウザの道具ほか、
  ほかのすべての道具は、モデルが引数を書き終えて `tool_start` が来るまで画面に何も出なかった。P40 のような遅い行では、
  デザインの HTML を書く間の数分、画面が止まって見える。
- 画面 (`ToolTraceView.tsx` の `ToolDraftLine`) は下書きを「道具の名前・`{path} に書いています…` か `書き込みを準備しています…`・`N 行`」で出す。
  `tool_start` が来ると同じ段・同じ道具の最初の下書きを消し (`withoutDraftOf`)、始まらなかった下書きはターンの終わりに消す (`withoutDrafts`)。
  ハーネスはどの呼び出しも `start_call` で `tool_start` を送る (知らない道具・断る呼び出しも)。
- `DraftScan` の行数は、引数の文字列の中の改行 (`\n`) の数。デザインの HTML も同じに数えられる。
