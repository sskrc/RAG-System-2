# デザインの場を開くとサイドバーが開けない・スマホ用のメニューのボタンが出ている (Issue #33、2026-12-11)

利用者の報告: 「デザインツールなどをひらくとサイドバーが開けない。モバイルとかようのサイドメニューを開くボタンがなぜか表示されている。」

方針は plan `chat-sidebar-with-workspace-2026-12-11.md`、変えたものは prs `chat-sidebar-with-workspace-2026-12-11.md`。

## 原因は 2 つ

### A. チャットの見出しのメニューのボタンが、どの幅でも出ていて、広い幅では何も開かない

- `PrivateAppShell.tsx` はどのタブにも `onMenuClick` (アプリのサイドバーを開く) を渡す。
- `chat/ChatHeader.tsx` は `onMenuClick` があればメニューのボタン (≡) を描く。`chat/ChatHeader.module.css` の
  `.drawerButton` は `display: flex` で、`@media` が無かった (注釈も「幅にかかわらず」)。
  `chat/__tests__/chatPieces.test.tsx` と `chatPiecesGuard.test.ts` がこの形を固定していた。
- アプリのサイドバー (`components/Sidebar.tsx`) が引き出しになるのは WIDE (1024px) 以下だけ。それより広いと常に出ている列で、
  `isOpen` は効果で `false` に戻される。押しても何も起きない。
- ほかのタブは `DrawerMenuButton` (`mobile-only-flex`、1024px 以下だけ表示) を使っている。チャットだけが外れていた。
  チャットはもと別の製品だったので「どの幅でアプリが引き出しになるか知らない」という形のまま残っていた。

### B. 作業の場 (デザイン) を開くと、会話の一覧が引き出しになって列から消える

- `chat/AIChatCore.tsx` は作業の場を出している間 (`workspaceShown`) に、`ChatSessionList` の `alwaysDrawer`・
  見出しの `listInDrawer`・`withSessionsEmbedded` を立てていた。どの幅でも一覧の列が消え、見出しには電話の幅でだけ出す
  「会話の題名 ⌄」の札が出る。札で引き出しは開くが、横にある ≡ (A) は何もしない。
- この形は決めたもの: `design-workspace-2026-11-23.md` (D4) と `chat-design-memory-schedule-2026-11-23.md` (I2) の
  「開いている間は会話を細い列に、一覧を引き出しに」。作業の場に幅を回すため。
- 引き出しの置き場がずれていた。`.sessions.sessionsEmbedded` は `position: absolute` で、エディタの Ctrl+L の欄
  (`PreviewAiChatPanel.module.css` の `position: absolute`) を包む箱にするつもりの形。チャットのタブでは、
  間に位置を持つ箱が無く、引き出しと幕がアプリ全体 (サイドバーの上まで) に掛かっていた。
- ブラウザの欄 (`BrowserPanel`、幅 `clamp(320px, 38%, 540px)`) が出ているときは、一覧は列のまま。引き出しにはならない。

## 幅の見積もり (計算、実測ではない)

アプリのサイドバーは 260px と余白で約 290px。一覧の列は 260px。会話は作業の場の横で `clamp(320px, 30%, 440px)`。

| 窓の幅 | チャットの幅 | 一覧を出したときの作業の場 | 一覧を引っ込めたとき |
| --- | --- | --- | --- |
| 1920px | 約 1630px | 約 900px | 約 1180px |
| 1440px | 約 1150px | 約 520px | 約 790px |
| 1280px | 約 990px | 約 380px | 約 650px |
| 1100px | 約 810px | 約 200px | 約 470px |

ブラウザの欄も同時に出ると、さらに 320〜540px 減る。一覧を常に列にすると狭い窓で作業の場がつぶれる。
引き出しにしたのはこのためだが、開く手が分かりにくかった。

## ついでに見つけたこと (同じ日に直した、prs の「追い」)

- 横向きの電話 (844×390 など) では、見出しの札は `(max-height: 480px)` で出るが、一覧は幅だけで引き出しになる
  (`useIsMobile` = 768px 以下)。札を押しても一覧は列のままで何も起きない。作業の場が無ければ一覧は見えているが、
  作業の場をカードから開くと (`openOnCanvas` は幅を見ない) 一覧は引っ込み、札は何もしない。この幅では
  見出しの左の切り替え (768px より広いので出る) で一覧を出せる。
