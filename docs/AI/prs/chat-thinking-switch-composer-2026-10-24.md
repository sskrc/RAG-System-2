# チャットの入力欄の思考の切り替え (段 T4 の入力欄の部分、2026-10-24)

方針は [chat-features-2026-10-22.md](../plan/done/chat-features-2026-10-22.md) の T。T4 のうち、設定画面の行の欄 (思考・深さ・送り方) は W2 の画面と一緒に入れるので、ここには入っていない。進捗表の T4 は、その欄が入るまで ✅ にしない。

## 何を変えたか

- 入力欄の権限のチップの隣に、思考の切り替え (`ComposerThinkingToggle`) を足した。
  - **出すのは、今のモデルの行が `thinking: toggle` のときだけ。** `always` と `none` の行、サーバーがまだ答えていない行 (`null`) には出さない。
  - ボタンは `aria-pressed`・`aria-label`・`title` を持つ。ターンの途中は押せない。
- 値は利用者ごとに `localStorage` の `aiChat.thinking.<uid>` に持つ (既存の `aiChat.modelId.<uid>` と同じ形、SC-70)。何も保存していなければ ON。OFF のときだけ `off` を書く。
- `POST /ai/chat` の本体に `thinking` を付ける。付けるのは `toggle` の行のときだけで、ほかは `null` (サーバーの `None` = ON)。承認の続きの要求も同じ `chatRequestBody` を通るので、同じ値が付く。
- 殻 (`AIChat.tsx`) に足したのは `thinking={agent.thinking}` の 1 行。状態と保存は `useChatAgentSettings` に置いた。
- 文言 `chat.thinking.*` を日本語と英語で足し、`.chat-mode-chip.is-on` の色を足した。

## 試験

- `useChatAgentSettings.test.tsx`: `toggle` の行だけ切り替えが出て値が送られる・保存と復元・答えのない行には送らない。
- `ComposerThinkingToggle.test.tsx`: 切り替えられない行では何も描かない・`aria-pressed`・名前・`title`・ターン中の `disabled`。
- `chatPreferences.test.ts`: 思考の値も利用者ごと。
- tsc・ESLint・vitest (`src/components/AIChat`・`src/theme`・`src/locales`、`controlNames` の番人を含む) が通った。

## 確かめていないこと

- 実機 (dev の gemma4:e4b で ON/OFF を切り替えて思考の表示が出る・出ないこと)。段 T5。
