# デザインの場を開いてもサイドバーと会話の一覧が開ける (Issue #33、2026-12-11)

調査は research `chat-sidebar-with-workspace-2026-12-11.md`、方針は plan `chat-sidebar-with-workspace-2026-12-11.md`。

## 変えたもの

- **メニューのボタン** (`chat/ChatHeader.module.css`): `.drawerButton` は `display: none`、`@media (max-width: 1024px)` で
  `flex`。アプリのサイドバーが引き出しになる幅でだけ出る。広い幅で押しても何も開かないボタンは消えた。
- **作業の場を開いたときの会話の一覧** (`chat/AIChatCore.tsx`): 一覧を引き出しにしない (`alwaysDrawer`・`withSessionsEmbedded`
  はエディタの Ctrl+L の欄だけ)。広い幅では列のまま引っ込めておき (`ChatSessionList` の `collapsed`、`.sessionsCollapsed`)、
  見出しの左の切り替えで横に出す。出したかどうか (`listBesideWorkspace`) は次に作業の場が開いたときも続く。
- **見出し** (`chat/ChatHeader.tsx`): `listInDrawer` を消した。`listShown`・`onToggleList` があると、左に一覧の切り替え
  (`PanelLeft`、名前は既存の `chat.sessions.open`「会話の一覧」、`aria-pressed`) を描く。768px 以下では消える
  (一覧は引き出しで、題名の札が開く)。新しい言葉は無い。
- **一覧** (`chat/ChatSessionList.module.css`): `.sessions.sessionsCollapsed { display: none }`。768px 以下の段で `flex` に戻す
  (引き出しはふだんどおり)。
- 注釈: `AIChatCore.module.css` の作業の場の説明、`ChatSessionList` の `open` の説明。
- 試験: `chatPiecesGuard.test.ts` (≡ は 1024px 以下だけ・切り替えは 768px 以下で消える・引っ込めた一覧は 768px 以下で戻る)、
  `chatPieces.test.tsx` (切り替えの有無・`aria-pressed`・押すと呼ぶ)。

## 確かめたこと

- `tsc -p tsconfig.app.json --noEmit` はきれい。
- `src/chat` と `controlNames`・`cssModuleClasses`・`clickables` の vitest 121 ファイル 929 件が通った。
- `src/__tests__/style` のうち `breakpoints` (単独で 10 件)・`important`・`styleConventions` ほかは通った。`cssModules` の 3 件の
  失敗は、ほかの作業中の変更 (`FileExplorer.module.css`・`PhotoFilterBar.module.css`・`RemoveBackgroundAction.tsx`) のもので、
  この変更のファイルではない。
- ESLint (変えたファイル) は通った。

## 残り

- 実画面での確かめ (plan の 6) は利用者の目で。
- 横向きの電話で題名の札が何もしない件は直していない (research の「ついで」)。
