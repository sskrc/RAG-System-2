# 監査 段 14: AI チャット (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 14。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-194 (high・L) 段 1: サーバーのターンを止める

停止ボタンと生成中の編集は、ブラウザの fetch を止めるだけでサーバーに何も伝えず、サーバーのターンは最後まで走った。その間に同じ会話へ送ると 409 になり、画面は「AI サービスへの接続に失敗しました」と出して送った文を捨てた。規模が L なので方針は [chat-turn-stop-2026-09-30.md](../plan/open/chat-turn-stop-2026-09-30.md) に切り出した。この段はサーバー側。

| 何を変えたか | どこ |
| --- | --- |
| ターンの表を「会話 ID → (持ち主の uid, 止める印)」にした。`POST /api/v1/internal/ai/chat/stop {session_id}` (画面からは `/api/fs/ai/chat/stop`) は持ち主のときだけ止めて 204、違えば (走っていない・ほかの人) 404 | `ai_chat/persistence.rs` (`stop_turn`)、`ai_chat/runtime.rs` (`stop`)、`api/mod.rs`、`api/ai_chat.rs` |
| 止める印はターンの本体に task-local で持たせ (`run_turn_stoppable`・`turn_stopped`・`until_turn_stopped`)、呼び出しを書き換えずに次の所で止まる: Ollama と OpenAI 互換のストリームの読み取り (チャンクを待つ間も。閉じると Ollama は生成をやめる)、ツールの実行 (future を落とす。子プロセスは kill_on_drop、一時ファイルは drop で消える。トレースには `stopped by the user`)、ステップの間 | `ai_chat/persistence.rs`、`ai_chat/ollama.rs`、`ai_chat/openai.rs`、`ai_chat/runtime.rs` |
| 止めたときは、画面に出ていた下書きを本文として保存し、状態は Stopped。ツールを呼んだステップの下書きは今までどおり取り消される | `ai_chat/runtime.rs` |
| 走っている間の送信の 409 は `{"error": "turn_in_progress"}` の JSON にした (画面が接続の失敗と見分けられるように) | `ai_chat/runtime.rs` |

### 確認

- `cargo test --lib` 719 件 (足したもの 3 件: 止められるのはターンを始めた人だけで、終わった後の stop は 404 / 100 ms ごとに流れる偽の OpenAI 互換のサーバーで、3 つ目のトークンで止めると、返答はそこまでで 2 秒より早く返る / 同じ偽のサーバーで会話のターンを走らせて止めると、保存された答えの行は流れたところまで (`t0t1t2…` で `t9` を含まない) で状態は Stopped、会話はすぐ次のターンを取れる)。clippy 0 件。
- 共有の dev でチャットを走らせると会話の行を書くので、実機では見ていない。画面の側 (段 2) はこの後。
