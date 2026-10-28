# カードの「実行」の結果が記録に残らない・yt-dlp が停止を見ない (2026-10-28)

[chat-generation-blocking-and-display-2026-10-28.md](../done/chat-generation-blocking-and-display-2026-10-28.md) (research) から、直していない 2 つを分けた。この文書は事実だけを書く。

## 1. カードの「実行」の結果は、会話の記録に残らない

- 「実行」の結果 (`operation_status`・`operation_result`) は画面の状態にだけ入る (`useOperationApprovals.ts` の `updateOperationCardIn`)。サーバーは記録の `tool_trace` を書き換えない。続きのターン (`operation_followup`) は同じ assistant の行に足すが、前のカードには触れない (`persistence.rs` の `merge_with_existing` は配列を足すだけ)。「却下」も同じ。
- dev の記録 (`2e99da3c…`、10-28 の音楽の生成) でも、カードは `pending_operation` を持ったままで、結果は無い。
- 模擬での実測: 開き直すと、カードは「実行確認が必要です」に戻り、「実行」「常に許可」「却下」が出る。押しても、サーバーの確認待ちの表にはもう無いので 409 になる。
- 生成に限らず、カードの「実行」で走る全部の操作 (編集・削除・yt-dlp・MCP・フォルダに保存する生成など) で同じ。フルアクセスで走った操作は、結果がツールの結果として記録に入るので起きない。

## 2. yt-dlp のダウンロードは停止を見ていない

- ダウンロードは利用者のジョブにせず、呼び出しの中で子プロセスとして走る (`operations.rs` の `execute_yt_dlp_operation`、上限 6 時間)。その中に停止 (`until_turn_stopped`) を待つ所が無い。
- フルアクセス: 自動で実行したカード (`approval.rs` の `settle_pending_result`) は、ツールの呼び出しと停止を競わせる `select!` (`agent_step.rs`) の外で待たれる。コードを読む限り、停止ボタンを押すと画面は空くが、サーバーのターンはダウンロードが終わるまで続き、その間に送ったメッセージは返される (実測はしていない)。
- カードの「実行」: 実行は別のタスク (`run_operation`、PA-252) で走るので、止める手段が無い。
- 生成は、フルアクセスでも停止でジョブが取り消される (`generation.rs` の `wait_for_job` が停止を待ち、捨てられても取り消す)。

## 3. カードの「実行」では会話が止まらない (行わない)

カードの「実行」はターンの外 (`/ai/operations/execute`) で走るので、yt-dlp やフォルダに保存する生成を承認しても、会話は止まらない。10-28 にユーザーが「yt-dlp と同じ実装でよい」とし、このままとした。
