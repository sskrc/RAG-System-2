# ターンの上限と、利用者ごとに公平な行の枠 (段 A3、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の A3。調査は [ai-router-current-state-2026-11-01.md](../research/open/ai-router-current-state-2026-11-01.md) の §1。
行の枠 `llm_slots` を `rag-core` へ移した前の段は [llm-bundles-2026-11-01.md](llm-bundles-2026-11-01.md) (B2)。

## 何が起きていたか

- ターンの上限は会話ごとの 1 つだけだった。全体と利用者ごとの上限は無く、`session_id` の無い要求は数えもしなかった。人数が増えると、ターンが何本でも始まり、LLM の行の前に並んだ。
- 行の枠 (`max_parallel`) は届いた順だった。1 人が 4 件待っているところへ別の人の 1 件が来ると、その人は 4 件が終わるのを待った。待ちの上限も無く、ターンの停止だけが待ちを終えた。
- 添付の画像の説明 (`analyze_image`) は枠を取らなかった。枠の上限も順番も素通りした。

## 変えたもの

| 何 | どこ |
| --- | --- |
| 設定の行 `ai_chat_max_turns` (既定 16)・`ai_chat_max_turns_per_user` (既定 3)・`ai_llm_slot_wait_seconds` (既定 600)。0 で上限を使わないのは前の 2 つ。周りの AI チャットの行 (`ai_chat_files_max_bytes_per_user`) に合わせ、画面の設定には出していない | `core/src/settings.rs`・`setup/host/10-settings.sh`・`docs/settings-reference.toml`・`settings.generated.ts` |
| `llm_slots` を作り直した。枠の数え方は、`Semaphore` から行ごとの待ち行列 (`Queue`) へ。空いた枠は、待っている利用者のうち、その行の枠を最後にもらったのが一番前の人へ (まだもらっていない人が先、同じなら先に来た人)、同じ利用者の中は届いた順。順番は「利用者を最後にもらった順に並べ、1 周ごとに各人の次の 1 件を取る」で決める (`Queue::order`)。待ちの上限 (`SlotTimeout`)、待っている間の「前に N 件」の通知 (`acquire_noting`・`Patience`)、落とされた待ちは待ち行から外れ、そのとき渡された枠は次へ回る | `core/src/llm_slots.rs` |
| 利用者は文字列で渡す。RAG-System は `user_of_uid(uid)` (`uid:<番号>`)。AI-Router (R2) は、トークンや呼び手の `end_user` を同じ口に渡す。API は `acquire(row, user, wait)` と `acquire_noting(row, user, patience, on_wait)` | 同上 |
| ターンの上限: `SessionTurnGuard::acquire_within` が、同じ会話・全体・1 人の順に調べて断る (`TurnBusy`)。`session_id` の無いターンも数える。確認待ちのカードの実行 (`acquire_operation`) は数えない。`start_turn` が設定を読んで渡す。断りはターンを作る前なので、何も書かない | `ai_chat/persistence.rs`・`runtime.rs`・`mod.rs` |
| 断りは `429` と `{"error": "chat_busy"}` と `Retry-After: 5`。同じ会話の 2 つ目は従来どおり `409 turn_in_progress`。画面は `chat_busy` を訳の文にして答えの吹き出しに出す (`chat.errors.chatBusy`、ja・en) | `api/ai_chat.rs`・`api/error.rs`・`useChatThread.ts`・`chatSessionsApi.ts` |
| 枠の待ちが 2 秒を超えると、状態の出来事 `{"type":"status","stage":"slot_wait","ahead":N}` を出し、N が変わるたびに送る。枠が取れたら `inference` に戻す。画面は「順番待ち (前に N 件)」(`chat.stageSlotWait`)。待ちの上限を過ぎたら、その呼び出しは失敗にする (ステップは「モデルがほかの依頼で埋まっていました」で終わる) | `ai_chat/provider.rs`・`chatStreamEvents.ts`・`chatTypes.ts`・`ChatMessage.tsx` |
| `analyze_image` も枠を取る (呼び出しの間だけ)。サブエージェントの子と題名づけは `chat_once` を通るので、元から同じ枠。呼び出しの利用者を `chat_once`・`analyze_image`・`analyze_image_at`・`open_original`・`analyze_original_file` に引数で渡した (タスクローカルにはしていない) | `ai_chat/*` |
| 字幕の翻訳 (`Translator`) も、利用者と待ちの上限を受けて枠を取る | `services/subtitle_translate.rs`・`api/subtitle_translate.rs` |
| `docs/ai-features.md` に「LLM の行の枠と、ターンの上限」、`docs/AI_Chat.md` に 1 段落 | `docs/` |

## 判断

- **利用者の単位は、RAG-System では uid。** サブエージェントの子・題名・画像の説明は呼んだ利用者のものとして数える。1 人の `task` が 4 本の子を同時に走らせても、順番は 1 人分の枠の取り合いになる。
- **順番は「最後にもらった番号」を見る。** 行ごとに持ち、行が空になったら忘れる。忙しい行では直近 4,096 回の分だけ覚える。長く待った人が飛ばされない (1 周ごとに必ず 1 件ずつ回る) ことを、試験の `users_take_turns` が固定する。
- **枠の上限は呼び出しのたびに読み直す。** `max_parallel` を上げると、待っている呼び出しが入る。下げると、持っている呼び出しが終わるまで新しい枠は出ない。以前は呼び出しごとに新しい `Semaphore` を作っていた。
- **枠の待ちの失敗は、ターンの中では文。** ターンの途中の失敗は今まで文 (`(エラー: …)`) で書く作り。HTTP を返す断りだけが `chat_busy` のコード。AI-Router の互換 API は、同じ `SlotTimeout` を 429 か 503 のコードに変える (R2)。
- **確認待ちのカードの実行は数えない。** カードの実行は会話のターンではなく、実行中のカードを二重に流さない仕組みと、利用者のログアウトで止まる仕組みだけを持つ。数えると、確認待ちのカードを押した利用者が、自分の別のターンの余白で断られる。
- **画面の `ChatMessage.tsx` の 1 分岐 (`slot_wait`) は、別列 (F2) が書き換え中のファイルの中にあり、そのコミットは F2 の列が持つ。** 入るまでの HEAD は、`slot_wait` を「考え中」と出す (動作は変わらない)。

## 試験

- `cargo test -p rag-core --lib llm_slots`: 9 件。枠の数・上限を上げると待っていた呼び出しが入る・**A が 4 本と B が 1 本待つと、B は A の 2 本目より先 (a1, b1, a2, a3, a4)**・枠を持っている利用者は待っている人の後ろ・待ちの期限 (待ち行から外れる)・落とされた呼び出しは場所を返す・待つと「前に N 件」を 1 回言う・待たなければ何も言わない・空いた行は覚えない。
- `cargo test -p fs --lib`:
  - `turns_are_limited_in_all_and_for_one_user`: 全体・1 人・`session_id` 無し・カードの実行は数えない・終わると空く・0 で無制限・既定の 16 と 3。
  - `a_turn_past_the_limits_is_refused_with_chat_busy`: 実際のハンドラが 429・`Retry-After: 5`・`chat_busy`。
  - `slot_tests`: 枠を待つステップが `slot_wait` を 1 回言い、期限で失敗して待ち行に残らない・待ちが終わると `inference` に戻る・**`analyze_image` が枠を取る** (枠を持たせておくと期限で失敗、空けると相手のサーバーまで進む)。
- `cargo test -p rag-core --lib`: 478 件が通り、前から落ちる `converter_sandbox::a_directory_holding_the_converters_own_program_is_not_covered` が落ちる。
- `cargo test -p fs --lib` (全件): 前から落ちる `a_job_reserves_the_disk_until_its_work_is_over`・`a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice…` のほか、全件を流した 1 回目は音楽・吹き替え・`a_picture_outside_the_limit_fails_the_job` など 10 件、2 回目は `a_stop_kills_the_program_a_call_waits_on` が落ちた。どれも単独では通る (`user_jobs` は 1 件を除き 67 件、`a_stop_kills…` は 3 回続けて)。全件を流すと重くなる時だけ落ちる試験で、この段の変更 (枠・上限) とは関係が見つからない (A2b の記録にも同じ型の揺れがある)。
- `cargo clippy --workspace --all-targets -- -D warnings`: 前から落ちる `subtitle_translate.rs` の `await_holding_lock` 1 件だけ。
- `scripts/check-settings-registry.sh`: 全部 OK。`./async-setup.sh settings --toml` と `docs/settings-reference.toml` の差は 0。
- 画面: `tsc -p tsconfig.app.json` 0 件・ESLint (触ったファイル) 0 件・vitest `src/locales`・`src/components/AIChat` 230 件 (新規: `withStatus` の `slot_wait`、`isChatBusy`)。

## 残したこと

- 実機の確かめ: 枠が 1 の行で、2 人が同時にチャットを送り、順番が交互になること (dev は 1 人用なので行っていない)。
- 画面の設定にターンの上限は出していない (周りの行と同じ)。設定ファイルか `PATCH /api/fs/config` で変える。
- R2 (AI-Router の互換 API) は `LlmSlots::acquire_noting` を、トークンごとの利用者の文字列で使う。クラスごとの同時実行数と 429 は R2 で足す。
- GPU の使用 (`use_model`) の待ちは、利用者ごとの順番になっていない (A2a の規則のまま、クラスの順と到着順)。枠を渡した後の話なので、この段の範囲外。

## コミットと dev

- コミット `3e6ccff3` (main に push 済み)。`git commit -- <自分のパス>` で入れ、他列のファイルは混ざっていない。`ChatMessage.tsx` の `slot_wait` の分岐だけは、F2 が書き換え中のため作業ツリーに置いた (F2 の commit に入る)。
- dev (rag-system-dev) の release を `3e6ccff3` の clean-src から作り直し (`fs`・`rag_index_worker`、2 分 19 秒)、`rag-backend` と `rag-index-worker` を入れ直した。`/api/fs/system/version` が `3e6ccff3`・`dirty: false`、`/ai/status` が online。スキーマは変えていない (DB の作業なし)。新しい設定は既定値で効く (dev の env には足していない)。
