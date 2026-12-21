# すべての道具の呼び出しを、書いている間から画面に出す (Issue #32、2026-12-11)

調査は research `chat-tool-drafts-all-2026-12-11.md`、方針は plan `chat-tool-drafts-all-2026-12-11.md`。

## 変えたもの

- **ハーネス**: `ToolSet::drafted` (`tool_set.rs`) が、ターンに出したすべての道具 (読み込み済みと、名前だけのもの) を挙げる。
  段の呼び出し (`agent_step.rs`) はこれを AI-Router の `llm-wire` に渡す。どの道具も、引数の最初の断片が来たときから
  `tool_draft` (道具・ファイル・行数) が画面に流れる。
- **契約**: `HostToolSpec::drafts` を消した (`contract.rs`・`hostTools.generated.ts`)。`HostToolSet::drafted` と、
  `fs_host.rs` の `drafts: facts.role == Role::EditsText` も消した。
- **画面** (`ToolTraceView.tsx`・言葉): ファイル名の無い下書きは「呼び出しを書いています…」(前は「書き込みを準備しています…」)。
  行数は 1 行以上のときだけ出す。デザインの道具 (`design_create`・`design_update`) は HTML の行数が増えていく。
- 文書: `docs/AI_Chat.md` の書きかけの説明。

## 確かめたこと

- `ai-harness` 306・`ai-host-contract` 24 が通った。前の `the_apps_say_which_of_their_tools_are_drafted` は
  `every_tool_offered_is_drafted` (読み込み前の `design_create` も挙がる) に替えた。
- `cargo check -p fs --tests` はきれい。
- 画面: `tsc` (`tsconfig.app.json`)・`src/chat` の vitest 118 ファイル 920 件・ESLint が通った。

## 残り

- dev の backend にはまだ入れていない (入れ直すと走っているターンを切りうるので、次に dev を入れるときに入る)。
  画面は Vite がリポジトリをそのまま配るので、言葉の変更はもう出ている。実画面の確かめは user-actions の U50。

## 追記 (2026-12-21)

- AI-Router を通るチャットでは、行数は増えていなかった。AI-Router (v0.15.0 まで) が引数の断片を捨て、呼び出しを段の終わりに丸ごと出していたため。
  AI-Router v0.16.0 の `ai_router_tool_draft` で直した。記録は `chat-tool-drafts-router-2026-12-21.md` (prs)。
