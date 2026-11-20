# 待ちの状態の表示 段 C9 (2026-11-20)

方針: [ai-chat-move-back-2026-11-20.md](../plan/open/ai-chat-move-back-2026-11-20.md) の判断 J12 と段 C9。前の段: [ai-chat-move-back-c8-2026-11-20.md](ai-chat-move-back-c8-2026-11-20.md)。AI-Router 側: `wait-stages-2026-11-20.md`。

## 出元

| 出元 | 画面に出る状態 | 道 |
| --- | --- | --- |
| チャットのステップ (`ai_router_wait` の `stage`) | `slot` → `slot_wait` (前に n 件)・`queue` → `queue_wait` (前に n 件)・`loading` → `model_loading`・終わり → `inference` | `router_call::Waits` が待ちを素通しし、`StepEvents::waiting(Wait)` が `status` に変える。2 回目以降のステップ (サーバーの道具の答えのあと) の待ちも通す (これまでは最初の 1 片が来た後の待ちを捨てていた) |
| チャットの道具のジョブ (画像・音楽・動画・3D・分離・高解像度化ほか) | 「順番待ち (前に n 件)」「モデル読み込み中」と、動いている間は % と段 | `tool_progress` に `state` (`queued`/`loading`/`running`) と `ahead` を足した。文は送らない (`message` は動いている間の % と段だけ)。画面が言葉を持つ |
| ファイルの画面の利用者のジョブ (`/api/fs/jobs` の upscale・separation・dubbing) | 「順番待ち」「順番待ち (前に n 件)」「モデル読み込み中」 | 契約の `UserJob` (vendor の `ai_contract`) には `ahead` の欄が無い。置き場は `stage` だけなので、待っている間の `stage` を符号にした (`queued`・`queued:3`・`loading`)。動いている間は AI-Router の言葉のまま |

## 変えたこと

- `RouterSink::waiting(Wait)` (`Wait` は client の `extensions::Wait`)。`Waits` の「最初の 1 片が来たら待ちは捨てる」ゲートを外した。待ちの `done` は、すでに文字が流れていても `inference` を出す (害は無い)。
- `LoopEvent::ToolProgress { call_id, message, state?, ahead? }`。`state`・`ahead` は無いとき出さない。`ahead` は `queued` のときだけ。`turn.generated.ts` は (ai-chat の生成の試験が戻っていないので) 手で追従した。
- `services::job_progress_event(call_id, &Progress)` が `tool_progress` の JSON を作る (単体の試験)。`user_jobs::router_job::wait_stage` が待ちの符号を作る (単体の試験)。
- 画面 (`apps/frontend-web/src/chat/`): `waitingLabel` (`chatStreamEvents.ts`) が status の段から言葉を選ぶ (`queue_wait` に前の件数を足した: `chat.stageQueueWaitAhead`)。`ChatMessage` の待ちの表示は、最初の言葉より前だけだったのを、待ちの段なら 2 回目以降のステップ (すでに道具の行がある) でも出すようにした。`ToolTraceView` の動いている道具の行は `progress_state`・`progress_ahead` を言葉にする (`chat.progress.waitQueued`・`waitQueuedAhead`・`waitLoading`)。ファイルの画面は `AppJobMonitor` が `userJobStageText` (`components/jobRows.ts`) で符号を言葉にする (`jobs.waitQueued`・`waitQueuedAhead`・`waitLoading`)。

## 試験

- harness: `a_wait_is_told_before_the_reply_and_after_it` (`router_call.rs`。ステージ 3 種と、返事の途中の待ち)・`the_stages_of_the_waits_are_the_screens_statuses` (`llm_calls.rs`。偽の AI-Router が `slot`・`queue`・`loading` を送り、`status` の列を確かめる)。
- fs: `a_jobs_state_is_told_to_the_screen_as_codes`・`a_job_that_waits_has_a_stage_code`。
- vitest: `chatStreamEvents.test.ts` (`withToolProgress` の state・ahead、`waitingLabel` の全部の段)・`components/jobRows.test.ts`。tsc は通る。

## 見ていないこと

- 実機 (dev) での待ちの表示。AI-Router 側の待ちの出来事は v0.6.0 の試験でだけ確かめられている。
- 画面を描いた (DOM の) 試験は書いていない。文言を選ぶ関数と、状態を持つ関数を単体で見た。
