# チャット: 答えの途中の追加の指示と、止めたときの文の戻し (調査)

2026-11-23。依頼は 2 つ。

- 会話を止めた (キャンセルした) とき、直前のメッセージを入力欄に自動で入れる。
- 生成中でも、モデルに追加の指示を送れるようにする。ほかのハーネスの作りを参考にする。

ここは事実だけを書く。直し方は `chat-steer-and-stop-restore-2026-11-23.md` (plan) に書く。

## いまの動き

### 画面

- 送信ボタンは、答えの途中は停止ボタンになる (`ComposerSendButton.tsx`)。Enter は `if (!loading) onSend()` で、答えの途中は何もしない (`ChatComposer.tsx`)。入力欄そのものは打てる。
- 停止は `useChatThread.stop`。サーバーに `POST /api/fs/ai/chat/stop` を送り、読むのをやめて、泡に「停止」の印を付ける。入力欄には何も戻らない。
- 送った文が戻るのは、会話がまだ前の答えの途中で断られたとき (409 `turn_in_progress`) だけ (`useChatComposer.giveBack`)。
- 編集 (`AIChatCore.editMessage`) は、走っているターンを止め、その位置から会話を切り (`truncateFrom`)、文と添付を入力欄に戻す。
- 音声の会話の割り込み (`useVoiceConversation` の `stopTurn`) も `thread.stop` を呼ぶ。

### サーバー

ターンは 4 段を通る。

1. fs の API (`api/ai_chat.rs`)。`ActiveTurns` が会話ごとに走っているターンを 1 つ持つ (`persistence.rs`)。停止は、そこの `CancellationToken` を切る。
2. fs の読み手 (`chat_turn.rs` の `Reading::read`)。エンジンの流れを読み、停止が来たら `ChatLine::stop_turn(turn_id)` を呼ぶ。行に書く trace は `chat_screen.rs` の `Ledger` が組む。知らない種類のイベントは `Ledger::plain` で捨てられる。
3. エンジン (`turns/`)。`LiveTurn` がターンのイベントの記録と停止の印を持つ。ループのイベントは `events.rs::to_wire` で名前を替えて流す。ここも知らない種類は捨てる。
4. ハーネス (`chat/harness/src/turn_loop.rs`)。`AgentLoop::step` を `max_agent_steps` まで回す。道具を呼んだ段は `StepEnd::Next`、道具のない返事は `StepEnd::Answer` で抜ける。返事は抜ける前に `messages` に積まれている (`agent_step.rs`)。途中で書いた文を答えから外して trace へ移す仕組み (`assistant_text`、`take_back_draft`) が、すでにある。

ターンの途中で外から文を入れる道は、どの段にもない。1 ターンは、利用者の行 1 つと答えの行 1 つになる。`numberTurnRows`・`truncateFrom`・`hasRunningTurn`・途中から読み直す道は、どれもこの形を前提にしている。

## ほかのハーネス

公式の文書は直接は確かめていない。どれも第三者の記事と issue。

| | 途中で送った文の扱い | ターンが先に終わったとき | 止めたとき |
| --- | --- | --- | --- |
| Claude Code | 待ち行列に入れる。入力欄の上に灰色で出る。走っている道具が済んだところで、同じターンの中でモデルに渡る | 待っていた文が、打った順に次のメッセージとして出る | Esc は走っているターンを止める。済んだ作業は残し、待っていた文はその直後に送る。↑ で待ち行列を入力欄に引き戻せる |
| Codex CLI | Enter は今のターンに入れる (steer)。Tab は今の作業のあとに出す (queue)。道具の呼び出しの最中に入れた文は、その呼び出しには効かない | 書かれていない | 書かれていない |

出典:

- [Mid-Turn Steering in Codex CLI](https://codex.danielvaughan.com/2026/03/29/codex-cli-mid-turn-steering/)
- [Claude Code: queue messages while working](https://wmedia.es/en/tips/claude-code-queue-messages-while-working)
- [Codex steer vs queue](https://www.memorylake.ai/en/blogs/codex-steer-vs-queue)

止めたときに直前の文を入力欄へ戻す動きは、claude.ai や ChatGPT の画面で見られる。答えが出る前に止めると、送った文が消えて入力欄に戻る。今回は文書では確かめていない。
