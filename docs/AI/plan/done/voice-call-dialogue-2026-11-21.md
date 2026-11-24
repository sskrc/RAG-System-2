# 通話の画面を全二重の音声対話 (Haru-4B) につなぐ (2026-11-21)

利用者の指示 (2026-11-21): 「Haru-4B を対話モードでは使いたい」。AI-Router 側の段は `dialogue-haru-2026-11-21.md` (向こうのリポジトリの `docs/AI/`) と `haru-server.md`、バックエンドは別の非公開リポジトリ `sskrc/haru-server`。3 つの区間で同じメッセージを使う取り決めは向こうの文書にある。

残りの段 (実機の通し・取り込む版の固定) は [voice-call-dialogue-remaining-2026-11-21.md](../done/voice-call-dialogue-remaining-2026-11-21.md)。何を変えたかは [voice-call-dialogue-2026-11-21.md](../../prs/voice-call-dialogue-2026-11-21.md)。

## 判断

| # | 判断 | 理由 |
| --- | --- | --- |
| J1 | 通話は、`/ai/status` の `dialogue` が true のときだけ対話モードにする。そうでなければ今の通話 (文字起こし → チャット → 読み上げ) を**触らない** | 行が無い環境を壊さない。`dialogue` = 設定 `ai_chat_dialogue_enabled` かつ AI-Router が `dialogue` の種類を出す |
| J2 | ブラウザは fs の WebSocket にだけつなぐ。AI-Router の URL・トークンはブラウザに出さない。fs はブラウザの `start` から `language` だけ読み、`card` は設定 (`ai_chat_dialogue_*`) から作る | 汎用の中継にしない。チャットのシステムプロンプトや道具の文はモデルに渡さない (モデルは指示に従う助手でも道具の使い手でもない) |
| J3 | 同じオリジンの要求だけ・会話の持ち主だけ・1 人 1 本。無認証でも使える (今の通話と同じ)。ログアウト・無認証が有効になる・タブが落ちるで閉じる | `browser_wisp.rs` と `editor_collab.rs` の扱いに合わせた。ターンと同じ `bind_to_login` の道 (`TurnBinding`) |
| J4 | 終わったら、モデルの文字をつなげて**答え 1 つ**として会話に残す。前に「(音声通話)」という**隠しのユーザーの行**を 1 つ置き、答えの行の `row_id` を `dialogue` にする | 答えだけの行は、次のターンの履歴に「ユーザーなしの助手」が並んで一部のプロバイダーが断る (`transcript_for_prompt` は隠しの行も拾う)。列を足さずに印を付けるには、すでにある `row_id` が使える。画面は `row_id` が `dialogue` の行に「音声通話 (対話モデル)」と出す。利用者の声は文字にならない |
| J5 | 録音の枠 (3,200 サンプル = 6,400 バイト) に切るのはブラウザの AudioWorklet だけ。fs は長さを検めるだけで、作り直さない | 取り決めのとおり。24 kHz の AudioContext が作れないブラウザは `unsupported` |
| J6 | 順番待ち・読み込み中の文言は、チャットの他の待ち (`chat.progress.waitQueued*`・`waitLoading`) と同じ言葉 | 画面の言葉を増やさない |
| J7 | 対話モードではカメラ・画面共有・考えるの操作を出さず、「声は文字にならず、道具もファイル検索も使わない」と 1 行出す | モデルは画像を見ず、考えない |
| J8 | `other_name` (利用者の表示名) は渡さない | 今の fs には表示名を安く引く道が無い (ユーザー情報は別の道)。カードの欄は任意なので省ける |

## 進み

| # | 段 | 状態 |
| --- | --- | --- |
| 1 | 設定 `ai_chat_dialogue_*` 8 行 (`settings!` ・`settings_table`・`settings-reference.toml`・管理者の画面「チャット」の節) | ✅ `check-settings-registry.sh` と設定の画面の試験が通る |
| 2 | `/ai/status` に `dialogue` (契約 `AiStatus`・生成の型・鍵の集合の試験) | ✅ |
| 3 | 中継の核 `src/ai_chat/dialogue.rs` (チャンネルの上。`start` の 10 秒・カードを設定から・枠の長さの検査・`end`・文字の蓄積・会話への保存) | ✅ 偽の AI-Router の `/v1/dialogue` を使う試験 5 本 |
| 4 | 扉 `api/ai_chat_dialogue.rs` と経路 `GET /api/fs/ai/chat/sessions/:session_id/dialogue` | ✅ `routes.ts` の行と契約の試験 |
| 5 | フロント: 枠切り `dialogueFrames.ts`・状態機械 `dialogueSession.ts`・取り込みの worklet・`DialogueCall` (マイク・ソケット・再生)・`useDialogueCall`・`VoiceCallView` の対話の表示・通話ボタンの分岐・終了後の会話の読み直し | ✅ 型・eslint・枠切りと状態機械の試験 |
| 6 | 文書 (この文書・`prs/`・`AI_Chat.md`) | ✅ |
| 7 | 実機 (dev + 実際の haru-server か AI-Router の `--mock`) での通し・取り込む AI-Router の版の固定 | ⬜ [remaining](../done/voice-call-dialogue-remaining-2026-11-21.md) |
