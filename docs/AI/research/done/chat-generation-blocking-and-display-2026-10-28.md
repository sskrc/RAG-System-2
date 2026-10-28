# チャットの生成が会話を止めない・出し方がばらばら・勝手にダウンロードされる (2026-10-28)

依頼: 音楽生成は、yt-dlp や ffmpeg のようにチャットを止める (ブロックする) はずなのに止めていない。画像はそう変えたはずだが確かめてほしい。返ってきた音楽はチャット欄に出るが、見た目に統一感がない。ブラウザが勝手にダウンロードする。

この文書は事実だけを書く。

**済んだもの**: 1 (チャット欄に出す生成は確認なしでターンの中で作るようにした。カードの「実行」は yt-dlp と同じくターンの外のまま、というユーザーの判断)・2・3。直し方は [chat-generation-blocking-and-display-2026-10-28.md](../../plan/done/chat-generation-blocking-and-display-2026-10-28.md) (plan)、変えたものは [chat-generation-into-chat-2026-10-28.md](../../prs/chat-generation-into-chat-2026-10-28.md)。4 と yt-dlp の停止は [chat-generation-blocking-and-display-remaining-2026-10-28.md](../open/chat-generation-blocking-and-display-remaining-2026-10-28.md) に分けた。

## 調べ方

- dev の会話の記録 (`ai_chat_messages.tool_trace` と `ai_chat_attachments`) を読んだ。
- 画面は、HEAD のビルドを `e2e/` の模擬の API で動かして撮った。会話は dev の記録と同じ形にした。承認の応答は 5 秒遅らせ、その間に送信欄の状態を読んだ。ダウンロードは、`download` 属性の付いたリンクのクリックを記録して数えた。

## 1. 「止まる」かどうかは、生成の種類でなく承認のやり方で決まる

生成の呼び出しは、画像も音楽も、ジョブが終わるまで返らない (`ai_chat/generation.rs` の `wait_for_job`、[chat-generation-waits-2026-10-25.md](../../prs/chat-generation-waits-2026-10-25.md))。違うのは、その呼び出しがどこで走るかである。

| 承認 | 走る所 | 会話 |
| --- | --- | --- |
| フルアクセス・「常に許可」 | ターンの中 (`approval.rs` の `settle_pending_result`) | ターンが続く。送信ボタンは停止ボタンになり、押すとジョブも取り消される |
| カードの「実行」 | `POST /ai/operations/execute` (`runtime.rs` の `run_operation`) | ターンは無い。送信欄は空いたまま |

dev の記録では、画像の生成 (4 件) と yt-dlp のダウンロード (6 件) は全部フルアクセスで走っていた (`auto_approved: full_access`)。音楽の生成 (1 件、`afbc7b73…`) だけがカードの「実行」で走っていた。ユーザーが見た違いはこれで説明がつく。**画像も、カードの「実行」で走れば音楽と同じく止まらない。**

カードの「実行」の道の中身:

- `run_operation` はターンの見張り (`SessionTurnGuard`) を取るが、会話を渡さない (`acquire(…, None, uid)`)。会話ごとの「走っているターン」の表に載らないので、同じ会話に新しいメッセージを送れる。そのターンの LLM は、生成のジョブと同時に走る (GPU を取り合う。10-25 の変更が避けたかったこと)。
- 停止ボタンが出ないので、利用者がチャットから生成を止める手段が無い。ジョブは応答が返ってから転送の窓に登録される (`useOperationApprovals.ts`) ので、窓からも止められない。
- 画面の印は、カードの「実行中...」の回転だけ。
- 模擬での実測: 応答を待つ間、停止ボタンは無く (`.is-stop` 無し)、入力欄も送信ボタンも有効だった。

### yt-dlp と ffmpeg

- **yt-dlp**: ダウンロードは利用者のジョブにせず、呼び出しの中で子プロセスとして終わるまで走る (`operations.rs` の `execute_yt_dlp_operation`、上限 6 時間)。止まるのはフルアクセスのときだけで、カードの「実行」では生成と同じく会話は空いている。
  - どちらの道でも、停止を見ていない。生成の `wait_for_job` は `until_turn_stopped` を待つが、yt-dlp の実行にはそれが無い。フルアクセスでは、自動で実行したカードの実行 (`settle_pending_result`) はツールの呼び出しと停止を競わせる `select!` (`agent_step.rs`) の外にある。コードを読む限り、停止ボタンを押すと画面は空くが、サーバーのターンはダウンロードが終わるまで続き、その間に送ったメッセージは返される (実測はしていない)。カードの「実行」では、実行は別のタスクで走る (PA-252) ので、止める手段が無い。
  - ジョブでないので、進み具合は「yt-dlpを実行中...」の動く帯だけで、割合は出ない。転送の窓にも出ない。
- **ffmpeg**: 変換のジョブを始めた所で返る (`execute_ffmpeg_operation` は `start_job` のあと待たない)。どちらの承認でも会話は止まらない。進み具合はカードの行と転送の窓に出る。

## 2. 勝手にダウンロードされる

- `output=chat` の生成は、ジョブの出力を「呼び手が受け取る」形で残す (`user_jobs/generation.rs` の `Destination::Kept` → `save: false`)。チャットはそれを会話の添付に置く (`keep_in_chat`)。
- ジョブは `save_to_storage: false` のまま、転送の窓に登録される (`useChatJobs.registerJobs`。カードの「実行」の応答からも、フルアクセスのターンの `tool_result` からも)。
- 窓は、終わったジョブのうち `save_to_storage` が偽のものを「ダウンロード用のジョブ」とみなし、出力をブラウザにダウンロードさせる (`UserJobsProvider.tsx`)。これは高解像度化の「ストレージに保存しない」(一時ダウンロード) のための動きで、会話に置いたものは対象でない。
- 模擬での実測: 「実行」のあと、`Chill-Lofi.flac ← /api/fs/jobs/job-gen/download` のダウンロードが 1 回起きた。
- どちらの承認でも起きる。画像を `output=chat` で作っても起きる。

## 3. 同じ生成物が、場面ごとに違う形で出る

撮った画面 (音楽 1 曲、`output=chat`):

| 場面 | 出る所と形 |
| --- | --- |
| カードの「実行」の直後 | カードの中にプレイヤー。名前だけで、アイコン・大きさ・長さが無い (`ToolTraceView.tsx` の `renderGeneratedFiles`。画像の図の列 `.chat-code-figures` の中に、添付の箱 `.chat-media-attachment` を置いている) |
| 同じ会話を開き直したあと | 吹き出しの**先頭**に、添付のカード (音符のアイコン・名前・7.8 MB・プレイヤー、`MessageAttachments`)。カードの中には何も無い |
| フルアクセス (ターンの中) | カードの中にプレイヤー (直後と同じ形)。開き直しても同じ |
| 利用者が添付した音声 | 吹き出しの先頭に添付のカード (アイコン・名前・大きさ・長さ) |
| `output=file` | 答えの下の「提示されたファイル」(`PresentedFiles`、サムネイルか行) |

画像の `output=chat` は、`run_code` の図と同じ形 (`.chat-code-figure`、幅いっぱい・名前の帯) で出る。利用者が添付した画像は、幅 360px までの画像カード (名前・大きさ) で出る。

カードの付属の表示も生成に合っていない。

- 実行中の行: `ffmpegジョブを開始中...` と出る (`renderInlineProgress` は yt-dlp 以外を全部 ffmpeg の文で言う)。
- ジョブの行: `変換ジョブ` `completed · 100%` (`renderFfmpegJobs` を全部のジョブに使う。ジョブの元のファイルが無いので「変換ジョブ」の既定の名前になり、状態は英語のまま)。
- `保存先: 一時ダウンロードのみ` (`save_to_storage: false` を、高解像度化の意味で読む)。実際は会話に置いてあり、ダウンロードではない。
- カードの「実行」のあと、カードの要約にモデル向けの文がそのまま出る: `…チャット欄に出しました: Chill-Lofi.flac (id=ae45…)。フォルダに保存するよう頼まれたら、この id で save_chat_files を使います。` (`operation_summary` に応答の `context` を入れている)。添付の id とツールの名前が利用者に見える。

## 4. カードの「実行」の結果は、会話の記録に残らない

- 「実行」の結果 (`operation_status`・`operation_result`) は画面の状態にだけ入る (`updateOperationCardIn`)。サーバーは記録の `tool_trace` を書き換えない。続きのターン (`operation_followup`) は同じ assistant の行に足すが、前のカードには触れない (`persistence.rs` の `merge_with_existing` は配列を足すだけ)。
- dev の記録 (`2e99da3c…`) でも、カードは `pending_operation` を持ったままで、結果は無い。
- 模擬での実測: 開き直すと、カードは「実行確認が必要です」に戻り、「実行」「常に許可」「却下」が出る。押しても、サーバーの確認待ちの表にはもう無いので 409 になる。
- これは生成に限らず、カードの「実行」で走る全部の操作 (編集・削除・yt-dlp・MCP など) で同じ。
- 生成では、結果 (`generated`) が記録に無いので、`attachmentsToShow` が添付を除かず、3 の「開き直したあと」の形になる。

## 関係するコード

| 何 | どこ |
| --- | --- |
| カードの「実行」の入口 | `api/ai_chat.rs` `execute_operation` → `ai_chat/runtime.rs` `run_operation` |
| フルアクセスでの実行 | `ai_chat/approval.rs` `settle_pending_result`・`lift_operation_outcome` |
| 生成の呼び出しと待ち | `ai_chat/generation.rs` `execute_generation_operation`・`wait_for_job`・`keep_in_chat` |
| 生成のジョブ | `services/user_jobs/generation.rs` (`Destination::Kept`)・`remote_ai.rs` (`beside_turn`) |
| 続きのターン | `ai_chat/followup.rs` (`OperationRuns`・`operation_followup`) |
| 画面のカード | `AIChat/ToolTraceView.tsx` (`renderGeneratedFiles`・`renderInlineProgress`・`renderFfmpegJobs`・`renderPendingOperation`) |
| 承認のボタン | `AIChat/useOperationApprovals.ts` |
| 転送の窓のダウンロード | `contexts/UserJobsProvider.tsx` |
| 添付の出し方 | `AIChat/MessageAttachments.tsx`・`chatMessages.ts` `attachmentsToShow` |
