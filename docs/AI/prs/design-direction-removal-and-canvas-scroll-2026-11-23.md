# デザイン: 方向性 (デザインシステム) を消す・紙の表示は領域が巻く (2026-11-23)

方針は `design-direction-removal-and-canvas-scroll-2026-11-23.md` (plan)。コミットは `5e9d2abf`。

## 変えたこと

### R1 方向性を丸ごと消した

利用者の指示は「方向性みたいなものを決めるのはいらない」。消す範囲は、利用者が「選択と決まりを消す」を選んだ。

- **画面**: デザイン領域の右上の選択 (`DesignSystemPicker`)・その管理の窓・`designApi` の 5 つの関数・`routes` の 3 行・鍵 `design.system.*` を消した。`ChatWorkspaceProps` からは `session`・`onSessionChanged` を消し、`useChatSessions.noteSession` も消した。どれも選択のためだけにあった。
- **モデルへの決まり**: 「`<design_system>` に従う。無ければ 5 つの方向から 1 つ選び、どれを選んだか答えで言う」の行を、「色・字・余白は依頼に合わせて 1 つの調子にまとめ、差し色は 1〜2 色にします」に替えた。`design_create` の案内からも `<design_system>` の文を消した。
- **ターン**: 次のものを消した。
  - 契約: `TurnBody.design_system`、`<design_system>` の節 (`design_system_section`・`DESIGN_SYSTEM_*`)。
  - ハーネス: `TurnInput.design_system`。`system_prompt_with_design` は `system_prompt_with_memory` にした。
  - fs: `TurnShape.design_system`、`design_system_body`。
- **仕組み**: 次のものを消した。
  - 同梱の 4 つ (`design/systems/*.md`・`BUILTINS`)。
  - ストア (`ai_chat_store/design_systems.rs`) と API (`/ai/chat/design-systems`・`/sessions/:id/design-system`)。
  - 契約の `DesignSystemRow`・`DesignSystemInput`・`ChatSession.design_system`。`chatApi.generated.ts` は作る試験で書き直した。`turn.generated.ts` は手で消した。
- **スキーマ**: 表 `ai_chat_design_systems` (と索引) と、列 `ai_chat_sessions.design_system` を消した。
- **dev の DB**
  - 写しで、表と列を落とした形を新しいスキーマと比べ、差がないことを先に確かめた。dev には利用者のデザインシステムも、それを選んだ会話も 0 件だった。
  - そのうえで dev に当てた。手順: `rag-backend`・`rag-index-worker` を止める → `metadata.db.bak-design-systems-2026-11-23` に写す → `DROP TABLE` と `ALTER TABLE … DROP COLUMN` → 新しいバイナリで起動。
- **文書**: `docs/AI_Chat.md` と `docs/chat-harness.md` から、デザインシステムの記述を消した。

### R2 紙の表示のスクロールバー

- 紙の表示 (`pages`・`sheet`) では、枠を紙の高さにし、外の領域 (`.stage[data-paper]`) が巻く。
  - スクロールバーは、チャットの欄に共通の細いもので、領域の右端に出る。
  - `scrollbar-gutter: stable` で、スクロールバーが出ても幅と縮みは変わらない。
- 枠の中は `@media screen` で `overflow: hidden` にした。
- 紙の高さは `body` の高さで、アプリの `ResizeObserver` が測る。直接の編集やつまみで変わったら、測り直す。`sheet` の紙は、少なくとも 1 枚の高さを持つ。
- 領域が巻く高さは、高さだけを持つ要素 (`.sizer`) で作った。高さは、縮めた紙の高さに上下の余白を足した分。

### ついでに直したもの

- e2e の `checks/design.mjs` は、版の選択の箱を探していた。前のコミット (`eea882bd`、版の送り) で落ちていたのを、「版 2 / 2」と「前の版」のボタンに合わせた。

## 確かめ方

- `cargo test -p ai-host-contract -p ai-harness --lib` (23・273 件) と `cargo test -p fs --lib` (1,563 件) が通った。fs の試験 `a_conversation_is_asked_with_the_design_lines_under_the_tools` は、ターンに `design_system` が無いことと、決まりに方向の行が無いことを見る。
- `tsc`、変えたファイルの eslint が通った。
- 本物の Chrome (e2e)
  - `ch-design-paper`
    - 領域が巻き、枠は 2 枚の紙より高く、枠の中は巻かない。
    - 右上の選択が無い。
    - 撮った絵を見て、スクロールバーが領域の端にあることを確かめた。
  - `ch-design-sheet` が通った。
  - `checks.mjs design`: 4 件すべて通った (版の送り・コメント・直接の編集とつまみ・スクリプトなしの描画)。
- dev: `5e9d2abf` のバイナリで起動し、スキーマの不一致は出なかった。`/api/fs/ai/chat/design-systems` は 404 になった。

## 残したこと

- **demo (`rag-system-demo`) の DB**: demo は古いバイナリで動いている。次に demo を更新するときに、同じ変更を当てる:
  - `DROP TABLE ai_chat_design_systems;`
  - `ALTER TABLE ai_chat_sessions DROP COLUMN design_system;`

  当てないと、新しいバイナリはスキーマの不一致で起動しない。
