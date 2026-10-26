# 音声会話の画面をチャットの色のまま続け、声の選択と画面の共有を足した (2026-10-24)

方針は [chat-voice-call-seamless-2026-10-24.md](../plan/done/chat-voice-call-seamless-2026-10-24.md)。
前の版は [chat-voice-call-2026-10-24.md](chat-voice-call-2026-10-24.md)。

## 何を変えたか

| 変更 | 場所 |
| --- | --- |
| 黒い地と丸いボタンの列をやめた。枠の地のまま、アクセントのグラデーションの球 (状態で動く) と薄い広がり、最後の行の字幕 | `VoiceCallView.tsx`・`VoiceCallView.module.css` |
| 入力欄の形 (`chat-composer`・`chat-composer-shell`・`chat-composer-bar`) をそのまま使い、文字の行を状態の表示に。終了 (`chat-send-button is-stop`) は送信ボタンと同じ位置 | 同上 |
| 思考は通話専用のスライダーをやめ、入力欄と同じ `ChatModelMenu` (音声会話の間だけの思考を渡す) | 同上・`AIChat.tsx` |
| 見せている映像を舞台いっぱいに。カメラは `cover`、画面は `contain`。球と字幕は下の板 | `VoiceCallView.module.css` |
| 声の選択。`useVoiceConversation` が `voices`・`voice`・`selectVoice` を持ち、`chatPreferences` の `voice` に覚える。`pickVoice(voices, language, chosen)` | `useVoiceConversation.ts`・`chatPreferences.ts`・`hooks/useSpeech.ts` |
| 画面の共有。`useCameraShare` を `useLiveShare` にし、`source` (`camera` か `screen`) を 1 つ持つ。画面は `getDisplayMedia`、トラックの `ended` で止まる。添付の名前は `<source>-live.jpg` | `useLiveShare.ts`・`hooks/mediaDevices.ts` (`screen`・`hasGetDisplayMedia`) |
| 文言: `chat.cameraShare` を `chat.liveShare` (カメラ・画面・送信中・プレビュー・画面の失敗) に。`chat.voiceChat.voice`。`chat.camera.unsaved` を「カメラ・画面の画像 (保存なし)」に。`chat.voiceChat.thinking` を削除 | `locales/{ja,en}/translation.json` |

## 試験

- `mediaDevices`: 画面は `getDisplayMedia` だけを見る (平文 HTTP は insecure)。
- `pickVoice`: 選んだ声があればそれ、無ければ言語の最初の声。
- e2e `voice-call`: 終了が送信ボタンと同じ座標・モデルのチップが「思考なし」・メニューのスライダーで「高」・声を選ぶと `aiChat.voice.1000` に残る・カメラが舞台の 8 割を超える幅・画面に切り替わる (Chrome の偽の画面)・終えると入力欄の思考の保存に触れない。
  幅 1440 (ダーク・ライト) と 390 で撮って見た。`checks/chat.mjs` は `THEME=light` で明るいテーマを撮れるようにした。
- tsc・eslint (エラー無し)・vitest 全部 (239 ファイル・2074 件)。
- e2e `checks/chat.mjs` 全部。`long-opens-and-follows-at-the-bottom` (前から落ちる) と `give-back` (ときどき落ちる。今日の音声会話の変更の前のビルドでも 4 回に 1 回落ちた) のほかは通る。

## 確かめていないこと

- 実物のブラウザの画面の選択 (タブ・ウィンドウ・画面全体) と「共有を停止」、画面のフレームにモデルが答えること。
  [device-verification-pending-2026-10-13.md](../research/done/device-verification-pending-2026-10-13.md) の H2 に足した。
- Kokoro の実物の声の一覧で、声を変えた次の答えからその声で読むこと。
