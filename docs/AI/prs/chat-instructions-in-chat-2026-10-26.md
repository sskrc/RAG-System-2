# 「AI チャットへの指示」をチャットの画面に移した (2026-10-26)

## 何を変えたか

- 指示の欄を設定の画面から外した。チャットの会話の一覧の一番下に歯車の「AI への指示」を置き、押すとダイアログで書ける (`AIChat/ChatInstructionsDialog`)。
  - 一覧が短くても長くても、ボタンは一覧の下端に留まる (`ChatSessionList.module.css` の `.footer`、`margin-top: auto`)。
  - スマホでは会話の一覧の引き出しの下端に出る。エディタのチャットの欄 (常に引き出し) も同じ。
- ダイアログは開いたときに `GET /api/fs/ai/chat/preferences` を読む。読む・保存する・消す・「AI に渡る形」は前のカード (`Settings/ChatInstructionsCard`、消した) と同じ。
- 管理者が機能を切っているとき、前のカードは何も出さなかった。ダイアログは「管理者がこの機能を切っています」と出し、欄は残す (ボタンを押した人に理由が分かるように)。読み込めなかったときもそう言う。
- 訳語は `settings.chatInstructions` から `chat.instructions` に移し、`open`・`off`・`loadFailed` を足した。
- 利用者向けの説明 (`docs/AI_Chat.md`・`docs/ai-features.md`) の場所の書き方を直した。

## 試験

- `ChatInstructionsDialog.test.tsx` (前のカードの試験を移した: 切ってあるときの知らせ・保存と「AI に渡る形」・上限を超えたら保存できない)。
- tsc・ESLint・vitest (`src/components`・`src/locales`・`src/theme`・`src/lib`) が通った。
- e2e に場面 `ch-instructions` (ダイアログを開いた所)・`ch-instructions-mobile` (引き出しの下端) を足し、模擬の API に `ai/chat/preferences` を足した。両テーマで撮って見た。実機の画面は見ていない。
