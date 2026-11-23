# チャット: 答えの途中のメッセージと、止めたときの文の戻し (2026-11-23)

調査は `chat-steer-and-stop-restore-2026-11-23.md` (research)、方針は同じ名前の plan。

## 変えたこと

### 答えの途中のメッセージ (steer)

Claude Code の待ち行列に合わせた。文は走っている道具が済んだところで、同じターンの中でモデルに渡る。ターンが先に終わったら、次のメッセージとして出る。

- ハーネス (`chat/harness/src/steer.rs`・`turn_loop.rs`)
  - ターンの受け箱 `SteerInbox` を足した。`put`・`take`・`take_or_close`・`close` を持つ。`TurnInput.steer` で渡す。
  - ループは各段の前に受け箱を見る。文は `steer_message` (「作業の途中で、ユーザーから次のメッセージが届きました…」+ `ユーザー依頼:`) として `messages` に積み、`LoopEvent::Steer {id, content, step}` を流し、`ctx.tool_trace` に残す。
  - `StepEnd::Answer` で文が待っていれば終わらない。返事は `take_back` で trace に移し、文を積んで次の段へ進む。段の上限の最後の段では待たない。
  - 止めたターン (`turn_stopped()`) では受け箱を見ない (画面がその文を入力欄に戻すので、モデルに渡ると 2 重になる)。
  - 見ることと閉じることは 1 つの錠の中で行う (`take_or_close`)。ループの終わり方によらず `ClosesInbox` が閉じる。閉じたあとの `put` は `Closed` を返す。
- エンジン (`turns/`)
  - `LiveTurn.steer` に受け箱を持ち、`run.rs` がループに渡す。
  - `Line::steer` を足した (`SteerTaken`: `Taken`・`Ending`・`Unfit`)。
  - `events.rs::to_wire` が `steer` を通す。
- fs
  - `ActiveTurns` の各ターンに `SteerRelay` を持たせた。読み手 (`Reading::read`) は、エンジンのターンの id を知った時点で、それを relay に結ぶ。結ぶ前に来た文は relay が持ち、結んだときに渡す。
  - `Control.steer` を足した。`ServerState::steer_turn` を足した。
  - `POST /api/fs/ai/chat/steer` (`session_id`・`id`・`text`) を足した。応答は 204 (受けた)・409 (終わりかけ)・400 (空・長すぎ・待ちが多すぎ)・404 (走っていない)。
  - `chat_screen.rs` の `Ledger` が `steer` を行の trace に残す。
- 画面
  - `ChatTransport.steerTurn` を足し、`routes.aiChatSteer` を足した。
  - `useChatThread` に `steers` (まだ読まれていない文)・`steer`・`takeSteers` を足した。`steer` イベントが来たら一覧から外し、trace に `type: 'steer'` の項目を足す。ターンが終わったときに残っている文は、effect が次のメッセージとして送る。送るのは、要求がまだ出ている文がないときだけ。
  - ターンがカード (質問・承認) で止まって終わったときは、待っている文を送らずに入力欄に戻す。送ると、質問が答えられないまま「飛ばした」になる。カードで止まったかどうかは、流れのイベントで知った時点で覚える (`cardWaitsRef`)。泡の描画は 1 フレーム遅れるので、描いたメッセージから読むと間に合わない。
  - 次の 3 つでは、待っている文を送らずに捨てる。
    - 停止。捨てる文は `stop()` の戻り値として返す。
    - 編集で会話を切ったとき (`truncateFrom`)。
    - 会話を離れたとき。
  - 入力欄
    - 答えの途中は、停止ボタンを常に出す。文が入っていれば、その隣に送信ボタンを出す。
    - Enter は、入力欄に文があるときだけ送る。空の入力欄の Enter で止まることはない。
    - 待っている文は、入力欄の上に点線の枠で出す。
    - 添付のある文は、途中では送らない (知らせを出す)。
  - trace の `steer` は、利用者の泡と同じ色の小さな泡で、右に寄せて出す (「途中で送ったメッセージ」)。
- 型: `turn.generated.ts` に `steer` を手で足した。作る試験 (`the_frontend_types_are_generated_from_the_turn_wire`) はもう無く、前の版も手で足している。

### 止めたときの文の戻し

- `AIChatCore.stopFromComposer`: 停止ボタン (と、空の入力欄で答えの途中に押す送信) で止めたときに通る。
  - ターンがまだ何も見せていない (答えの文・考え・trace・やること表がない) とき: `editMessage` と同じく、その文の位置から会話を切って、文と添付を入力欄に戻す。
  - 何か出ていたとき: 止めた行は残し、文だけを戻す。
  - どちらの場合も、まだ読まれていない途中の文も一緒に戻し、もう入力欄にあった文はその下に残す。入力欄の添付も残し、切った文の添付はその前に戻す (`takeBackMessage(…, keepStaged)`)。
- `useChatThread.stoppedMessage`: 止める前に、そのターンが答えていた文と、何か見せたかどうかを答える。承認のあとの続き (`ChatTurn.hidden`) と、ほかのタブで始めたターン (`joined`) では、何も答えない。
- 音声の会話の割り込みは `thread.stop` を直接呼ぶので、入力欄には何も戻さない。

## 確かめ方

- ハーネス: `steer::tests` 2 件。`turn_loop::tests` に次の 2 件を足した。
  - `a_message_sent_while_answering_is_read_before_the_turn_ends`: 返事の途中に来た文で、ターンが 1 段延びる。trace は `assistant_text`・`steer` の順。終わったあとの `put` は `Closed`。
  - `a_message_waiting_goes_in_after_the_tools_results`
- fs: `chat_turn_tests::a_message_sent_while_answering_reaches_the_turn_and_its_row` (relay の待ち・行の trace)。`turns::events` の名前の試験に `steer` を足した。
- 画面: `useChatThreadSteer.test.tsx` 5 件 (確かめるまで待つ・届かなかった文は次のメッセージ・カードで止まったら戻す・停止で戻す・編集で捨てる)。カードの試験は、描いたメッセージから読む版では落ちた (送ってしまった)。`composerSendButton.test.tsx` に停止と送信が並ぶ試験を足した。
- `tsc -p tsconfig.app.json --noEmit`、変えたファイルの eslint、`vitest run src/chat src/lib/api src/components/RagSystemChat` は通った。
- `cargo test -p fs --lib`: 1,568 件が通った (落ちたものなし)。`cargo test -p ai-harness --lib` は 273 件、`cargo test -p ai-host-contract` は 23 件が通った。`cargo clippy -p ai-harness --lib --tests` で、今回の変更への指摘はなかった。
- 画面の試験は全部流した (`vitest run`): 3,896 件のうち 1 件だけ落ちた。`iframeSandbox.test.ts` が `chat/BrowserPanel.tsx:148` を指している。このファイルは今回変えておらず、前の commit (`afba1da8`) から落ちている。
- `cargo clippy -p fs --all-targets`: 統合試験を含めて組み立てが通った。指摘 (15 件) はどれも前からあり、今回変えた行のものはない。
- dev の実機では確かめていない (backend の release ビルドと入れ替えが要る)。

## 残したこと

- 途中のメッセージに添付は付けられない (受け箱は文だけ)。
- sub-agent (`task`) の中には入れない。親のループが次の段に進むまで待つ。
- 会話を切り替えると、まだ読まれていない途中の文は捨てる (入力欄に書きかけの文を捨てるのと同じ)。
