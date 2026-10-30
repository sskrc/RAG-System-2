# yt-dlp のダウンロードが停止を見ない (2026-10-29)

[chat-generation-blocking-and-display-remaining-2026-10-28.md](../done/chat-generation-blocking-and-display-remaining-2026-10-28.md) (research) から、直していない 1 つを分けた (カードの結果が記録に残らない件は 10-29 に直した)。この文書は事実だけを書く。

**10-30 に直した**: [chat-operation-stop-2026-10-30.md](../../prs/chat-operation-stop-2026-10-30.md)。以下は直す前の事実。

## yt-dlp のダウンロードは停止を見ていない

- ダウンロードは利用者のジョブにせず、呼び出しの中で子プロセスとして走る (`operations.rs` の `execute_yt_dlp_operation`、上限 6 時間)。その中に停止 (`until_turn_stopped`) を待つ所が無い。
- フルアクセス: 自動で実行したカード (`approval.rs` の `settle_pending_result`) は、ツールの呼び出しと停止を競わせる `select!` (`agent_step.rs`) の外で待たれる。コードを読む限り、停止ボタンを押すと画面は空くが、サーバーのターンはダウンロードが終わるまで続き、その間に送ったメッセージは返される (実測はしていない)。
- カードの「実行」: 実行は別のタスク (`run_operation`、PA-252) で走るので、止める手段が無い。
- 生成は、フルアクセスでも停止でジョブが取り消される (`generation.rs` の `wait_for_job` が停止を待ち、捨てられても取り消す)。

