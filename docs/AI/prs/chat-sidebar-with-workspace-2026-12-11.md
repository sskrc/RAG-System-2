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
  失敗は、前から落ちている番人 (`FileExplorer.module.css`・`PhotoFilterBar.module.css`・`RemoveBackgroundAction.tsx`、12-09 の
  `chat-upstream-errors-2026-12-09.md` にもある) で、この変更のファイルではない。
- ESLint (変えたファイル) は通った。

## 追い: 横向きの電話の札 (同じ日)

- 見出しの題名の札 (`.headerSession`) と、ページ名を隠す `.title` を、`(max-width: 768px), (max-height: 480px)` の段から
  `(max-width: 768px)` の段へ移した。一覧が引き出しになる条件 (`ChatSessionList` の `useIsMobile`、幅だけ) と同じになり、
  札が出ているときは必ず引き出しを開く。横向きの電話 (844×390 など) では札の代わりにページ名が出て、一覧は列
  (作業の場が開いていれば見出しの左の切り替え) で出る。前は札を押しても何も起きなかった。
- 短い画面で詰める残り (「できること」の文字を隠す・隙間・余白) は前の段のまま。
- 番人: `chatPiecesGuard.test.ts` で、札を出す `@media` が `(max-width: 768px)` の 1 つだけであること。
- 確かめたこと: `src/chat` と `breakpoints`・`important`・`styleConventions` の vitest。`simulationHtml.test.ts` の 1 件は
  ほかの作業で `apps/backend-rs/chat/harness/src/simulation.rs` が動いている途中のもの、`chatMarkdown.test.tsx` の 1 件は
  負荷で時間切れ (単独では通る)。ESLint は通った。

## 残り

- 実画面での確かめ (plan の 6) は利用者の目で。横向きの電話で札が出ず、ページ名と一覧の列が出ることも見る。
