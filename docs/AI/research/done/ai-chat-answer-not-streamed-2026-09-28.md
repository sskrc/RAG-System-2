# AI チャットの回答本文がストリームされない (2026-09-28)

依頼: 「Thinking などは TextStream されるが、ツール使用後の標準的な出力が TextStream されない。仕方のないことか」。

調査だけ。方針は [plan/done/ai-chat-answer-streaming-2026-09-28.md](../../plan/done/ai-chat-answer-streaming-2026-09-28.md)、
修正は [prs/ai-chat-answer-streaming-2026-09-28.md](../../prs/ai-chat-answer-streaming-2026-09-28.md) に入った。
以下は修正前のコードの記述。

## 結論

仕方のないことではない。LLM サーバーからは本文も逐次届いているが、バックエンドがステップの終わりまで
**わざと溜めて**、最後にまとめて送っている。ツール使用後に限らず、ツールが有効なら 1 ステップ目で答える
場合も同じ (ツールを使った後に気付きやすいだけ)。

## 何が起きているか

### 思考は逐次、本文は溜めてから

`ai_chat/runtime.rs` `run_chat_request` のループ:

```rust
let stream_model_text = !tools_enabled;
...
chat_once(..., if stream_model_text { Some(&tx) } else { None }, // content_tx
               Some(&tx),                                        // thinking_tx
               Some(step))
```

- `thinking_tx` は常に `Some`。Ollama (`ollama.rs` `ollama_chat_once`) も OpenAI 互換
  (`openai.rs` `openai_chat_once`) も、`thinking` / `reasoning_content` の断片が届くたびに
  `thinking` イベントを送る。
- `content_tx` はツール無効のときだけ `Some`。ツール有効なら断片は `AssistantReply.content_chunks`
  に貯めるだけで送らない。
- ツールが無効になるのは `tool_schema` が空のときだけで、`build_tool_definitions` (`schema.rs`) は
  必ず `base_tool_definitions` を含む。**実運用では本文が逐次送られる経路は無い**。

### ステップが終わってから、溜めた断片を一気に送る

同じループで、生成が終わった後に:

| ステップの結果 | 本文の行き先 |
| --- | --- |
| `tool_calls` あり + 本文あり | `assistant_text` イベント 1 個 (トレースの中間ブロック)。`token` にはしない |
| `tool_calls` 無し (最終回答) | `content_chunks` を順に `token` イベントで送る。生成は済んでいるので間を置かずに全部届く |
| `tool_calls` 無し だが差し戻し対象 | 送らずに捨てる (`final_reply.clear()`)、差し戻しメッセージを足して次のステップへ |

差し戻し対象は 3 つ (すべて `runtime.rs`):

- 直前のツールが再試行可能なエラーで終わった → `retryable_tool_error_reprompt` (最大 2 回)
- 失敗したままの操作や未完了の todo がある → `unfinished_work_reprompt` (`loop_guard.rs`、1 ターン 1 回)
- ツール結果の直後に「どのようなお手伝い…」型の返事をした → `generic_tool_result_reprompt` (最大 2 回、
  `is_generic_help_reply` の文字列一致)

### 溜めている理由として読み取れるもの

コードにもコミット履歴にも理由は書かれていない (`stream_model_text` は初回コミットからある)。
コードの形から読み取れるのは次の 2 つ。

1. **ステップが終わるまで本文の種類が決まらない。** 同じ応答に `tool_calls` が付けば中間の独り言
   (`assistant_text`、トレースに出す)、付かなければ最終回答 (`token`、本文欄に出す)。
   `tool_calls` はストリームの後ろの方で届く。
2. **最終回答に見えたものを捨てることがある。** 上の差し戻し 3 つ。

### フロント側は追記しかできない

`AIChat.tsx` のイベント処理:

- `thinking` → `appendThinkingTraceChunk` が同じ `step` の thinking ブロックに追記する
  (ステップごとのブロックを逐次伸ばす仕組みは既にある)
- `token` → `fullContentRef.current += content` で本文欄に追記するだけ。取り消す・差し替えるイベントは無い
- `assistant_text` → トレースに完成済みのブロックを 1 個足す
- `metadata` (最後) → sources / presented_files / rawDetails を更新するが、本文 (`content`) は触らない

### LLM サーバー側の制約ではない

- OpenAI 互換: `common/openai_compat.rs` `StreamAccumulator` は `delta.content` と `delta.tool_calls`
  を別々に受けており、本文の断片は `tool_calls` の有無にかかわらず `StreamEvent::Content` として即座に出てくる。
  2026-09-20 の検証 (`prs/openai-compatible-chat-provider-2026-09-20.md`) でも llama-server はツール付きで
  断片を返している。
- Ollama: ツール付きでも `stream: true` で NDJSON の断片が届き、`ollama_chat_once` は各行の
  `message.content` を読んでいる (送っていないだけ)。

## 関連

- 保存: 最終回答は `finish_turn` が `final_reply` を別に書くので、再読み込み後の表示はストリーム経路と独立
  (`ai-chat-session-storage-2026-09-23.md`)。
- サブエージェント (`subagent.rs`) の `chat_once` は `content_tx` も `thinking_tx` も `None`。
