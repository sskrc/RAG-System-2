# チャットのヘッダーにブラウザとデザインのボタンを出さない (2026-11-30)

方針: `chat-header-no-panels-2026-11-30.md` (plan、done)。

## 変えたこと

- `ChatHeader` から、ブラウザのボタンとデザインのボタンを外した。
  - ブラウザのボタンは、サーバーにブラウザがあると、画面が 1 枚も無い会話でも出ていた。
  - デザインのボタンは、会話にページがあると出ていた。
  - ヘッダーに残るのは、会話の名前・共有・できること・新しいチャット。
- 欄を開く道:
  - ブラウザの欄は、ターンが使ったときと引き継ぎのときに開く。画面のカードの「ブラウザ欄で開く」からも開く。
  - デザインの領域は、ターンがページを作ったときに開く。ページの行の「右に開く」からも開く。
  - スマホと横のチャットでは自動では開かないので、カードから開く。
- `AIChatCore` の `toggleBrowserPanel` と、使わなくなった文言 (`chat.canvas.*`・`chat.browserPanel.button`・`toggle`) を消した。
- e2e の台本を、カードから開く形に直した。
  - 対象は `ch-browser-panel-mobile`・`ch-browser-live-mobile`・`design-canvas-draws-without-scripts`。
  - `design-canvas-draws-without-scripts` は、11-29 に名前が変わった印刷のボタン (「印刷する」) にも合わせた。

## 確かめたこと

- tsc が通った。チャットと locale の vitest も通った。
- e2e:
  - design の 4 件が通った。閉じたデザインの領域が「右に開く」でまた開く。
  - ブラウザの場面 4 つ (スマホの欄・ライブ・広い画面のライブ) が通った。スマホでは、画面のカードから欄が開く。
- 前からある壊れ (この変更とは関係が無い):
  - チャットの e2e 10 件 (`send disabled` ほか) は、変更前の HEAD のビルドでも同じく落ちる。
  - `unusedExports.test.ts` と、`useChatSessionsAddress.test.tsx` の lint 1 件も同じ。
- dev は作業ツリーを Vite で配っているので、この変更はそのまま出ている。
