# チャットのモデルの選択欄を表示名だけにした (段 W3、2026-10-24)

方針: [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の W3。

## 変えたこと

- `ChatModelMenu.tsx`: 選択肢の表示名の下に出していた `provider · model · group` を消した。「つながらない」の印だけ、行が答えないときに残る。
- チップの `title` を、表示名と「つながらない」だけにした (前は provider・model・URL。URL は管理者にだけ届いていた)。URL は設定画面の行で見られる。
- 表示名が空の行の既定 (`model @ group`、`core/src/config.rs`) は変えない。表示名は管理者が行ごとに決められるため。

## 試験

- `chatModelMenu.test.tsx` に「表示名だけを出す」を足した (選択肢の文字が表示名だけ、チップの `title` が表示名)。`AIChat` の vitest 114 件、`tsc --noEmit` が通る。
- 実画面は見ていない。
