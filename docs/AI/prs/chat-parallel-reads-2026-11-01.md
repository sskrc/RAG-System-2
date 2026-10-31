# 1 段の中の読むツールを並列に、サブエージェントの数を設定に (段 A4、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/open/ai-router-2026-11-01.md) の A4。調査は [ai-router-current-state-2026-11-01.md](../research/open/ai-router-current-state-2026-11-01.md) の §1。
前の段は [chat-turn-limits-and-fair-slots-2026-11-01.md](chat-turn-limits-and-fair-slots-2026-11-01.md) (A3)。

## 何が起きていたか

- モデルが 1 回の返事で `read_file` を 5 本返しても、ループは先頭から 1 つずつ走らせた (`agent_step.rs`)。待ち時間は 5 本の合計になった。並列に走るのはサブエージェントだけだった。
- 1 回の `task` で並べられるサブエージェントは 4 本まで。定数 `MAX_PARALLEL_TASKS` で、設定は無かった。

## 変えたもの

| 何 | どこ |
| --- | --- |
| 設定の行 `ai_chat_max_parallel_reads` (既定 4、1〜16、env `AI_CHAT_MAX_PARALLEL_READS`) と `ai_chat_max_parallel_subagents` (既定 4、1〜8、env `AI_CHAT_MAX_PARALLEL_SUBAGENTS`)。周りの AI チャットの行に合わせ、画面の設定には出していない | `core/src/settings.rs`・`setup/host/10-settings.sh`・`docs/settings-reference.toml`・`settings.generated.ts` |
| 1 回の返事の呼び出しを、`take_batch` が「まとまり」に分ける。続いて並ぶ読み取り (`ToolSpec` の分類が `Read`) は、上限までまとめて同時に走る。それ以外の呼び出しは、1 つずつ今までの道 (`run_call`) を通る | `ai_chat/agent_step.rs` |
| まとまりに入る条件 `runs_alongside`: 表の分類が `Read`・会話のループが自分で走らせるツール (`media_transcript`・`video_frames`) ではない・このループが読み込んでいる・ループの番人が拒んでいない・確認待ちのカードにならない。どれも変えずに判定できるので、判定で何も壊れない | 同上 |
| 同じ署名の呼び出しは同じまとまりに入れない (次のまとまりになる)。ループの番人は前の失敗を見てから次を見るので、同時に走らせると見る順が変わる | 同上 |
| `run_call` を 3 つに分けた: `start_call` (数える・`tool_start`)・`route`・`finish_call` (確認待ちの処理・失敗の記録・イベント・結果の追加)。まとまりも 1 つの呼び出しも、`finish_call` を通る。失敗の数え方・ループの番人・未完了の差し戻しは同じ 1 か所 | 同上 |
| まとまり `run_reads`: 全部の `tool_start` を呼び出しの順に出し、`FuturesOrdered` で同時に走らせ、前から順に `finish_call` で取る。モデルへの結果・画面の `tool_result`・記録の `tool_trace` は呼び出しの順。ターンの停止は、走っている読み取りを全部落とし (`until_turn_stopped`)、それぞれ停止のエラーを返す | 同上 |
| サブエージェントの同時の数を設定にした。`task_tool_definition` (説明文と `maxItems`)・`specs_from_args` (超えたら「tasks は N 件までです」)・`run_task_tool` が同じ設定を読む。定数 `MAX_PARALLEL_TASKS` は消した | `ai_chat/subagent.rs`・`ai_chat/schema.rs` |
| `docs/AI_Chat.md` に「読み取り系ツールの並列」の段落、「1 ステップあたりのツール呼び出し数」と `tasks` の説明を直した。`docs/ai-features.md` の「最大 4 件」を設定に | `docs/` |

## 判断

- **まとまりに入れるのは `Read` の分類だけ。** `EditText`・`ChangeFiles`・`Outbound`・`Code`・MCP は入れない。書くものは、前の読み取りが全部終わってから 1 つで走り、その後ろの読み取りは次のまとまりになる。MCP のツールは表の外で、読むか書くかが分からないので、1 つずつのまま (A6 で扱う)。
- **メディアの 2 つ (`media_transcript`・`video_frames`) は入れない。** 会話のループが進み具合の行を付けて走らせ、GPU を取る。並べると同じグループを取り合うだけで、進み具合の表示も 1 本になる。
- **確認待ちは並べない。** 確認を求める行 (`confirm_reads`) の読み取りは、呼び出しの時点でカードになる。カードを作った時点でターンが止まる今までの動きのまま、まとまりには入れない。方針の言うとおり、判定には `read_confirmation_card_seen_by` そのものを使う (別に書き写さない)。
- **同じ署名の呼び出しは並べない。** ループの番人は、同じ署名の呼び出しが 2 回失敗した後で 3 回目を断る。同時に走らせると、1 つ目の失敗を見る前に 2 つ目を通すので、番人の数え方が変わる。同じ署名は次のまとまりに回し、番人が前の失敗を見てから判定する。
- **結果は、早く終わった順でなく呼び出しの順に出す。** 遅い読み取りが先頭にあると、後ろの結果はその終わりまで画面に出ない。代わりに、モデルへの結果・`tool_trace`・画面が全部同じ順になる。画面は `call_id` で `tool_start` と結び付けるので、順が混ざっても崩れないが、順を揃えた方が記録の読み返しも簡単。
- **停止の扱いは 1 つずつと同じ。** 走っている読み取りは落とされ (子プロセスは落とすと止まる)、それぞれ `tool_error` (停止のエラー) になる。そのあとのステップの初めに `turn_stopped` で止まる。
- **サブエージェントの子も同じ段を通る。** `AgentLoop::step` は会話と子で 1 つなので、子が返した読み取りの列も同じ上限でまとまりになる。

## 画面

`tool_start` と `tool_result`/`tool_error` を `call_id` で結ぶ作り (`traceTimeline.ts` の `callEntries`) なので、画面のコードは変えていない。まとまりの `tool_start` が先に並び、続けて結果が呼び出しの順に並ぶ形でも、呼び出しは 1 行ずつになることを試験 (`parallelToolTrace.test.ts`) に固定した。

## 試験

- `cargo test -p fs --lib agent_step` 11 件 (新規 8):
  - `reads_in_a_row_run_together`: 3 つの読み取りが、全部始まってから終わる (3 本で待ち合わせる柵を、1 つずつ走らせるループは通れない)。`tool_start` が先に 3 つ、結果が呼び出しの順。
  - `results_keep_the_order_of_the_calls`: 先頭の読み取りが一番最後に終わっても、モデルへの結果・画面・`tool_trace` は呼び出しの順。
  - `a_call_that_is_not_a_read_ends_the_run`: 読み取り 2・`todo_write`・読み取り 2 で、3 つのまとまりに分かれ、前のまとまりが全部終わってから後ろが始まる。
  - `the_setting_is_how_many_reads_run_together`: 上限 1 で 1 つずつ、2 で 2 本ずつ。
  - `the_same_call_twice_is_not_run_together`・`only_plain_reads_run_alongside` (読み取りだけが入る。メディア・コード・MCP・無い名前は入らない)・`a_read_that_is_a_card_is_not_run_together` (確認待ちの行は 1 つ目のカードで止まり、2 つ目以降は始まらない)・`a_stop_ends_every_running_read` (走っている 3 つが全部落とされ、3 つとも停止のエラーを返し、次のステップが `Stopped`)。
- `cargo test -p fs --lib subagent`: `the_number_of_tasks_is_the_setting` (件数の検査・定義の説明と `maxItems` が設定の値)。
- `cargo test -p rag-core --lib settings`: `the_parallel_limits_of_the_chat_are_checked` (既定 4・4、範囲の外は `Between`)。
- `cargo test -p fs --lib ai_chat` 369 件が通る。
- `cargo test -p fs --lib` (全件): 前から落ちる 3 件 (`a_job_reserves_the_disk_until_its_work_is_over`・`a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice…`) のほか、全件を流したときだけ `api::shares::public_upload_revalidation_tests` の 2 件が落ちる (A2b の記録と同じ。単独では 6 件とも通る)。
- `cargo clippy -p fs -p rag-core --all-targets -- -D warnings`: 前から落ちる `subtitle_translate.rs` の `await_holding_lock` 1 件だけ。ワークスペース全体の clippy は、別列が書いている途中の `router/` の試験で落ちるので、`fs` と `rag-core` だけで見た。
- `scripts/check-settings-registry.sh`: 全部 OK。`./async-setup.sh settings --toml` と `docs/settings-reference.toml` の差は 0。
- 画面: vitest `parallelToolTrace.test.ts` 2 件・ESLint 0 件。

## 残したこと・気づいたこと

- 実機の確かめ (下)。
- 画面の細かい揺れ: まとまりの途中で、先に終わった呼び出しの行は、まだ走っている呼び出しの行の下に出る (`callEntries` は、終わった呼び出しを結果の位置に置くため)。全部終わると呼び出しの順に戻る。直すなら `traceTimeline.ts` で、終わった呼び出しを開始の位置に置く。F2 が書き換え中のファイルなので、この段では触っていない。
- 設定の画面には出していない (周りの行と同じ)。設定ファイルか `PATCH /api/fs/config` で変える。
- MCP のツールは 1 つずつのまま。並べるには、読むか書くかを MCP の注釈 (`readOnlyHint`) から知る必要がある (A6 の範囲)。

## コミットと dev

- コミット `b0cd6859` (main に push 済み)。`git commit -- <自分のパス>` で入れ、`git show --stat` で他列のファイルが混ざっていないことを確かめた。`traceTimeline.test.ts` は別列が書き換え中だったので、画面の試験は新しいファイル `parallelToolTrace.test.ts` に置いた。
- dev (rag-system-dev) の release を `b0cd6859` の clean-src (`git archive HEAD`) から作り直し (`fs`・`rag_index_worker`、2 分 31 秒)、`rag-backend` と `rag-index-worker` を入れ直した。`/api/fs/system/version` が `b0cd6859`・`dirty: false`、`/ai/status` が online。スキーマは変えていない (DB の作業なし)。新しい設定は既定値 (読み取り 4・サブエージェント 4) で効く。

## 次に確かめること

- 実機 (dev の DB に試験の会話を書かないため、この段では行っていない): チャットで「この 3 つのフォルダの中身を見て」のように頼み、モデルが 1 回の返事で `list_files` を複数返したとき、画面に `tool_start` が続けて並び、結果が呼び出しの順に付くこと。`AI_CHAT_MAX_PARALLEL_READS=1` で 1 つずつに戻ること。
