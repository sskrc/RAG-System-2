# デザインの場を開いてもサイドバーと会話の一覧が開けるようにする (Issue #33、2026-12-11)

調査は research `chat-sidebar-with-workspace-2026-12-11.md`、変えたものは prs `chat-sidebar-with-workspace-2026-12-11.md`。

## 決めたこと

- **メニューのボタン (≡) は 1024px 以下だけ出す。** アプリのサイドバーが引き出しになる幅と同じ。決めるのは
  `ChatHeader.module.css` の `@media (max-width: 1024px)` (幅で変わる見た目は class と `@media`)。
  チャットの部品にはアプリの `mobile-only-flex` を付けない (チャットの部品はモジュールの名前だけ、`chatPieces.test.tsx`)。
- **作業の場を開いても、一覧は引き出しにしない。** 広い幅では列のまま、作業の場の幅のために引っ込めておき、
  見出しの左の切り替え (`PanelLeft`、名前は「会話の一覧」、`aria-pressed`) で横に出し入れする。出したかどうかは覚えておき、
  次に作業の場が開いたときも同じにする。768px 以下では切り替えは消え、一覧はふだんどおり画面の引き出し
  (題名の札で開く)。
  - 前の決め (`design-workspace-2026-11-23.md` D4・`chat-design-memory-schedule-2026-11-23.md` I2 の「一覧を引き出しに」) を
    これで替える。作業の場に幅を回すという目的は「引っ込めておく」で残す。
  - 引き出しの「チャットの中に収める」ための `sessionsEmbedded` はエディタの Ctrl+L の欄だけのものに戻る。
    これで引き出しがアプリ全体に掛かる置き場のずれ (調査の B) も無くなる。
- ブラウザの欄は今のまま (一覧は列のまま)。開けないという問題は無い。
- 横向きの電話の札 (調査の「ついで」): 札と題名の入れ替えを、一覧が引き出しになる条件 (幅 768px 以下だけ) と同じ `@media` に移す。短い画面では題名が残り、一覧は列 (作業の場では切り替え) で出す。

## 進捗

| # | 段 | 状態 |
| --- | --- | --- |
| 1 | `.drawerButton` を `display: none` にし、1024px 以下で `flex`。試験 (`chatPiecesGuard.test.ts`) を新しい形に | ✅ 2026-12-11 |
| 2 | `ChatSessionList` に `collapsed` (`.sessionsCollapsed`、768px 以下では効かない) | ✅ 2026-12-11 |
| 3 | `AIChatCore`: 作業の場で `alwaysDrawer`・`withSessionsEmbedded` を立てない。`listBesideWorkspace` と見出しの切り替え | ✅ 2026-12-11 |
| 4 | `ChatHeader`: `listInDrawer` を消し、`listShown`・`onToggleList` の切り替え (768px 以下で消える) と試験 | ✅ 2026-12-11 |
| 5 | 型・`src/chat` の vitest・幅の番人・ESLint | ✅ 2026-12-11 |
| 5b | 札と題名の入れ替えを `@media (max-width: 768px)` へ (横向きの電話で札が何もしなかった)。番人 (`chatPiecesGuard.test.ts`) | ✅ 2026-12-11 |
| 6 | 実画面で確かめる: 広い窓でデザインを開き、≡ が無いこと・切り替えで一覧が横に出入りすること・1024px 以下で ≡ がサイドバーを開くこと・768px 以下で題名の札から一覧の引き出しが開くこと・会話と作業の場の間に `.withWorkspace` の隙間 (`--chat-x-space-4`、前は `withSessionsEmbedded` が 0 に消していた) が付いて見た目がよいこと (768px 以下の上下並びも)・横向きの電話 (844×390) では札が無く、ページ名と一覧の列が出ること | user-actions へ移す (coordinator) |
