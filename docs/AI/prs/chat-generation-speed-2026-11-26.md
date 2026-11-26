# チャットの答えに生成速度 (tok/s) を出した (2026-11-26)

調べ: `chat-generation-speed-2026-11-26.md` (research/done)。方針: 同名 (plan/done)。

答えを書き終えたら、答えの下に「57.1 tok/s」を出す。束のときに出る「答えた行」の名前と同じ行に並べる。マウスを載せると、何トークンを何秒で書いたかと、何を含むかを出す。

## 何を計るか

- 時計は RAG-System の側 (`StepEvents`、`chat/harness/src/llm_calls.rs` の `WritingClock`) に置いた。AI-Router を通る行も外の API の行も、同じ 1 つの仕組みで計る。AI-Router は変えていない。
- 1 歩の時計は、最初の断片 (考え・本文・書きかけのファイル) で動き出す。呼び出しが返ると止まる。言葉が流れたあとに AI-Router の待ちが来たら止まり、次の断片でまた動く。
- 待ち・モデルの読み込み・プロンプトの読み込みは最初の断片より前に済むので、入らない。考え (thinking) のトークンは入る。
- 1 歩の値は「サーバーが数えた出力トークン − 時計が動いた回数」÷「時計が動いた時間」(`GenerationSpeed::of_step`)。最初のトークンは時計が動き出したときに来ていたので、回数ぶん引く。AI-Router のベンチマークと同じ取り方。
- 断片の無い歩・数の無い歩・1 ms 未満の歩は数えない。断片の数からの見積もりはしない。
- ターンの値は、会話の歩の和 (`ChatSessionState.generation`)。副エージェントの歩は入れない。

## 変えたところ

- 契約 (`ai-host-contract`): `GenerationSpeed { tokens, ms }` を足した。`LoopEvent::Metadata`・`MessageView` に `generation` を足した。`chatApi.generated.ts` は試験で書き直した。`turn.generated.ts` は生成する試験がもう無いので、同じ形で手で足した。
- ハーネス: `chat_timed` (`chat_once` は速度を捨てる薄い殻にした)。`AgentLoop::step` が会話の歩だけを足し、`send_metadata_and_done` が載せる。
- fs: `TurnEvent::TurnEnd.generation` → `chat_turn.rs` が画面の `metadata` と `TurnResult` へ → `finish_turn` → `finish_message`。
  - 列は `ai_chat_messages.generated_tokens`・`generating_ms` (NULL は計っていない)。
  - 承認のあとの続きは `merge_with_existing` で足し合わせる。続きが計れなかったときは前の値を残す。
- 画面: `applyMetadata` が続きの分を足す (サーバーと同じ)。`hydrateStoredMessage` が保存の値を読む。`ChatMessage` が答えの下に出す (流している間は出さない)。文言は `chat.generationSpeed`・`chat.generationSpeedDetail` (ja・en)。

## AI-Router の上流が返すもの (調べた範囲)

トークン数は、どの系統でも AI-Router の `message_delta.output_tokens` まで届く。dev の `jevk5-4b` で `output_tokens: 81` を確かめた。時間は届かない。llama-server の `timings` と Ollama の `eval_duration` は上流が返すが、AI-Router (`llm-wire`) が捨てるか読まない。詳しくは research の文書。

## 確かめ方

- `cargo test -p ai-host-contract --features ts`: 29 件通る (`a_steps_speed_leaves_out_the_first_token_of_each_run` を含む)。
- `cargo test -p ai-harness`: 276 件通る。足した試験は 2 つ。
  - `the_writing_clock_runs_from_the_first_piece_and_stands_in_a_wait`: 時刻を与えて、窓と待ちの止まりを確かめる。
  - `a_steps_speed_leaves_out_the_time_before_its_first_piece`: 最初の断片まで 400 ms 黙り、そのあと 20 ms おきに書く Anthropic の流れで、400 ms が入らないことを確かめる。
- `cargo test -p fs`: 1591 件通る。足した試験は `an_answers_speed_is_kept_and_a_continuation_adds_to_it`。`a_turn_is_asked_of_the_engine_and_what_it_hands_back_is_kept` に、`metadata` と行の `generation` を足した。
- clippy (`fs`・`ai-harness`・`ai-host-contract`、`--all-targets`): 警告なし。
- 画面: `tsc -p tsconfig.app.json --noEmit` と eslint は通る。`vitest run src/chat` は 117 ファイル・919 件が通る。足した試験は `chatMessageSpeed.test.tsx`、`chatStreamEvents.test.ts` の合算、`chatSessionsApi.test.ts` の読み込み。
- 2026-11-26 に dev に入れた (下)。実際のターンで出る数字は、まだ見ていない。

## 入れるときの注意

`metadata.sql` に列を足したので、既存の DB (dev・demo) は今の形と合わず、新しいバイナリが開くのを拒む。入れるときは、DB を消すか、`ai_chat_messages` を組み直す (前に使った使い捨ての align の手順) 必要がある。

## dev に入れた (2026-11-26)

- `50f54453` を `git archive` で dev の `clean-src` に置き、`vendor/` も一緒に送った。そこで `cargo build --release --bins` を組んだ (`RAG_BUILD_DIRTY=0`)。
- 新しいスキーマを `:memory:` に流した DB と dev の DB を突き合わせた。違いは 2 つ。
  - `ai_chat_messages`: 列が 2 つ足りない。
  - `ai_chat_sessions`: コメントだけの違い。照合はコメントを数えないので、そのままにした。
- `rag-backend`・`rag-index-worker` を止め、`ai_chat_messages` を組み直した。
  - 手順: `foreign_keys=OFF`・`legacy_alter_table=ON` で古い表の名前を変え、新しい形で作り、共通の列を写し、古い表を消し、索引と FTS の引き金を作り直した。
  - 行は 734 件そのまま、`foreign_key_check` は空。写しで先に試した。
  - 前の DB は `metadata.db.bak-generation-speed-2026-11-26`。
- 起動のあと、再起動 0 回で動いている。

