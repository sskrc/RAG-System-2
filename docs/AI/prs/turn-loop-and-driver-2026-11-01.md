# ループから保存を外す: `turn_loop` と `TurnDriver` (段 B4、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の B4 (設計は §7 の `transcript_append`)。調査は [ai-router-current-state-2026-11-01.md](../research/done/ai-router-current-state-2026-11-01.md) の §1・§8。
前の段は [files-as-host-2026-11-01.md](files-as-host-2026-11-01.md) (B3b、ファイルのツールを `FsHost` に)。次の B5 でループを `ai-harness` に移す。

**振る舞いは変えていない。** 画面に流す出来事の形・順、会話の行に書くもの、確認待ちのカード、「常に許可」、ターンの上限は、そのまま。変わったのは、誰がそれを読み書きするかだけ。

## 何を変えたか

ターンは、サーバーの側 (ドライバー) と、会話を持たないループに分かれた。

| 何 | どこ |
| --- | --- |
| ループ `run_turn`。入力 `TurnInput` (前のやり取り `previous`・窓・ユーザー自身の指示・読んだ印 `has_read`・呼び手のツール・会話・開いているフォルダ・答えたカード)・出力 `TurnOutcome` (終わり方・答え・思考・画面が描くもの `ctx`・`transcript_append`)。窓に合わせて前のやり取りを削るのもここ (`fit_previous`) | `turn_loop.rs` (新規) |
| `TurnDriver`。ターンの前に会話へ書き (ユーザーのメッセージと空のアシスタントの行)、ループが要るものを読み、ループを回し、閉じる出来事を流し、答えと画面が描くものを行に書く | `turn_driver.rs` (新規)・`persistence.rs` |
| ループが頼む口 3 つ: `CurrentSettings`・`PendingStore` (`put`・`take`)・`ChatFiles` (`find`・`list`・`path_of`・`staged`・`write_bytes`・`append`) | `ports.rs` (新規) |
| サーバーの実装 (SQLite とプール、設定の店)。実体を書く `write_attachment_bytes` の本体はここ | `server_ports.rs` (新規) |
| `ChatContext` は `AppContext` に deref しない。ループの手 (設定・HTTP クライアント・モデルの状態と枠・行の選び方・死活・カードの店・ファイルの店) は欄で持ち、サーバーの木・ファイル・店は `ChatContext::app` | `context.rs` |
| `TurnRecord` は会話の id とアシスタントのメッセージの id だけにした。`user_seq`・`appending`・`auto_title` はドライバーの `OpenTurn` へ | `turn_loop.rs`・`persistence.rs` |
| 番人 `loop_boundary`: ループのファイル (26) が、サーバーの手とドライバーの関数を名指さない。チャットの全ファイルがどちらかの側に属す | `lib.rs` |

### ループとドライバーの境目

ドライバーが、ターンの前に読んでループに渡す。

- 前のやり取り (`history_for_prompt`) と、直前のステップの窓 (`last_context_length`)。ループが、窓の半分から固定の部分を引いた分に収まる新しい方から取る (前の `load_history` の後半。数え方も同じ)。
- ユーザー自身の指示 (`custom_instructions_for`)・会話が何かを読んでいたか (`conversation_has_read` に、添付と答えたカードの結果)・開いているフォルダと選択中のファイルの行。
- 答えたカードの記録: `operation_followup` が、拒否・質問への答え・見送りを `OperationFollowup::records` で返し、ドライバーが行に書く (前は `followup.rs` と `ask_user.rs` が `record_card_outcome` を呼んでいた)。質問の答えの path の確かめ (`place_in_storage`) は、ドライバーが関数で渡す (`Place`)。

ループは、次を頼む口を `ChatContext` から取る。

- 確認待ちのカードを積む・取る: `state.pending` (前は `ai_chat_store.put_pending_operation`・`take_pending_operation` を直に)。
- 会話のファイルを引く・並べる・書く: `state.chat_files`。ファイルを作るツール (`run_code`・`video_frames`・`web_search` のサムネイル・`create_simulation`・MCP の画像・生成) が、行と実体を足す所は、それぞれが同じ形で持っていた (`append_attachment` と `write_attachment_bytes`)。どちらを先にするかは、それぞれのまま (行が先のもの・実体が先のものが元からあり、直さなかった)。

ループが終わったあとのことは、ドライバーがする。

- 会話の最初のターンのタイトル (`name_first_turn`)。失敗したターンは付けない。
- 閉じる出来事 (`metadata` のあとに `done`。失敗したターンは `done` だけ)。タイトルの `session` 出来事が `done` の前に出る順は変わらない。
- 行への書き込み (`finish_turn`): 失敗は `Error`、カードで止まったターンは `Complete`、答えたターンは、止められたか読み手がいなければ `Stopped`、そうでなければ `Complete`。書くのは `done` を流したあと (前と同じ)。

## 判断

- **`transcript_append` は、ループが返し、行には書かない。** 中身は、答えたカードの呼び出しと結果とその後の文・ユーザーのメッセージ・ステップが足したもの (モデルの呼び出しと思考・ツールの結果・答え) を、モデルが読んだ順に並べたもの。会話の行には、呼び出し・結果・思考の署名を置く場所が無く、次のターンは行から前のやり取りを組み立てる。置き場所を作る (スキーマを足す) と、読む側が無いまま行が重くなり、いまのターンの前のやり取りも変わりうるので、呼び手が会話を持つ段 (C3) まで作らなかった。ドライバーはトレースの `turn_end` に出す (`AI_CHAT_TRACE` を付けたとき)。方針の B4 の文は「`transcript_append` を書く」だが、この点は方針の文を直さず、ここに理由を書いた (**確認してほしいこと**: 書くなら、C3 の前にスキーマを足すか、`tool_trace` と別の列にするかの決めが要る)。
- **終わりの出来事はループが流さない。** タイトルを付けるのは、答えのあと・`done` の前で、会話の行を読む処理 (`replace_auto_title`) を使う。ループが `done` を流すと、ドライバーが挟めないので、閉じる 2 つ (`metadata`・`done`) は呼び手が流す。R6 のターン API では、閉じる出来事は `turn_end` として `transcript_append` を持ち、ループの側で流すことになる。そのときタイトルの挟み方を決める。
- **`ChatContext::app` は残した。** ファイルとメディアのツール (`tools.rs` の振り分けの先)・カードの実行・ドライバーがサーバーの木とファイルを使う。ループの側から使わないことは、型でなく番人 (`loop_boundary`) が見張る。B5 でループがクレートに移ると、`app` は fs の側の文脈にしか残らない。
- **番人はソースを読む。** `lib.rs` の `layering` と同じ形。ループのファイルの production の行から、`.app`・`AppContext`・`ai_chat_store`・`crate::stores`・`crate::storage`・`crate::fsops`・`crate::vfs`・`crate::api`・`TreeStore`・`FileOps` と、ドライバーの関数 (`begin_turn`・`finish_turn`・`read_history`・`record_card_outcome`・`record_answer`・`mark_conversation_read`・`conversation_has_read`・`custom_instructions_for`・`name_first_turn`・`OpenTurn`)、fs の側の引き方 (`lookup_path`・`resolve_inode_by_path`・`check_visible`・`check_writable`) が出たら落ちる。`trace.rs` に `state.app.metadata` を足して落ちることを確かめ、戻した。もう 1 つの試験は、チャットの全ファイルが `LOOP` か `SERVER_SIDE` のどちらかに 1 回だけあることを見る (新しいファイルが検査の外に置かれない)。
- **`LOOP` に入れなかったもの。** `tools.rs` (組み込みのツールの振り分け。サーバーのツールへ行く)・`run_code.rs` (ユーザーのファイルを入力に読み、結果をフォルダに保存する部分を持つ)・`chat_files.rs` (引く側はループのもの、ストレージへ保存する側はサーバーのもの)・`media`・`generation`・`music`・`separation`・`chat_file_jobs`・`uploads`・`attachments`・`operations`・`safety` ほか。`SERVER_SIDE` に理由を書いた。B5 が分ける。
- **`SettingsStore` は trait `CurrentSettings` 越しにした。** ループが読むのは `current()` だけ。`Liveness` (死活) は `services::liveness` の型のまま (`row_choice` が trait で読むのは 1 つだけで、`Offer` は `serves` と `music_capabilities` も読む)。B5 に残した。

## 試験

- `cargo test -p fs --lib`: 1662 件通過・5 件失敗 (下の揺れ)。`ai_chat` は 404 件から 411 件 (新規 7 件)。ほかに番人 2 件。
  - `turn_loop` の 5 件 (**会話の店とプールを持たない状態**で、`PendingStore` と `ChatFiles` に試験用の実装を差した `ChatContext` で、ループだけを回す): 前のやり取りから答え、会話を 1 つも書かず、閉じる出来事を流さない (`transcript_append` はユーザーのメッセージと答え)・道具のターンの `transcript_append` が呼び出し・結果・答えを順に持つ・カードが渡した店に積まれ会話に結び付き SQLite の表には何も入らない・モデルに知らせる会話のファイルが渡したファイルの店から来る・モデルに聞けないターンは `Failed` で答えがエラーの文、`done` を流さない。
  - `turn_driver` の 2 件: ターンが最初のトークンの前に会話を開き、`metadata`・`done` の順に 1 回ずつ閉じ、行に答えと答えた行の id を書き、次のターンが行から前のやり取りを組み立てる・失敗したターンは `done` だけで閉じ、行は `Error` でエラーの文を持つ。
  - 番人 `loop_boundary` の 2 件。
  - 移した試験: 窓に合わせた前のやり取りの削り方 (2 件) は `turn_loop` へ、実体の書き込みの空き容量の下限 (1 件) は `server_ports` へ。
- 移す前からある `ai_chat` の試験 404 件は、そのまま通る。直したのは、`state.settings.save`・`state.ai_chat_store` を `state.app.…` と書く所 (機械的な書き換え 300 か所余り)、`TurnRecord` の欄 4 件、`question_followup` が答えの場所を引く関数を取るようにした呼び出し 5 件、`disk_floor` の「ユーザーのバイト列を書くファイル」の一覧 (実体を書く所が `persistence.rs` から `server_ports.rs` へ移った)。
- `cargo test -p fs --lib` 全件の失敗 5 件は前から落ちるか揺れるもの。`a_job_reserves_the_disk_until_its_work_is_over` (ディスクの空きに依る)・`pdftotext_and_soffice_give_the_text_through_the_converter`・`a_child_cannot_read_the_workers_environment`・並べたときだけ落ちる `a_full_wal_is_checkpointed_off_the_writer` (単独で通る)・全件のときに 1 回だけ落ちた `the_writers_of_a_users_bytes_enter_the_floor` (一覧を直して通る。上の)。
- `cargo clippy -p fs --all-targets -- -D warnings`: 前から落ちる `subtitle_translate.rs` の `await_holding_lock` 1 件だけ。
- `rag-core`・画面 (`apps/frontend-web/`) は変えていない。

## 残したこと・気づいたこと (B5 へ)

- ループは、まだ `tools.rs` の `dispatch_tool` を呼び、その先でメディアと生成のツール・`run_code` の保存・カードの実行 (`operations.rs`) が `ChatContext::app` を使う。これらは B5 の `MediaHost` と、`run_code` の入出力を呼び手のものにする作業で外れる。
- `Liveness`・`ChatState` の中の fs の型 (`UploadJobs`・`Transcriptions`・`McpHost` など)・`ChatRequest` (HTTP の本文の型) は、まだループの手の中にある。ループを移すとき、`ChatState` を分ける。
- ループが `HostToolSet` と `FileTool` の表 (`spec_of`・`class_of`) を引く所は B3b の prs のとおり (B5 で `HostToolSpec` の欄にする)。
- `run_code.rs` と `chat_files.rs` の 2 つは、ループの側とサーバーの側が 1 つのファイルに同居する。`SERVER_SIDE` の理由に書いた。

## 画面の確かめ (e2e)

画面 (`apps/frontend-web/`) は変えていない。前 (`ad9b13d2`) と後 (`3b220d47`) のコミットの `git diff` は画面の側で空で、API は模擬なので、前後の画面は同じものから作られる。前後の比較 (`screens.mjs`・`compare.mjs`) は、同じ入力を 2 回撮ることになるので意味が無い。代わりに、後のビルドで台本 `e2e/checks.mjs chat` を流し、23 件が全部通った (確認待ちのカード・承認と続き・拒否・質問・サムネイル・シミュレーションほか)。

比べるつもりで先に流した前後の撮影は、別の列 (F4) が同じ既定のポート (28898・28899) で自分のビルドを配っていたので、その版を撮ってしまい、使えなかった。撮った PNG は消し、ポートを変えて台本だけ流し直した。

## dev での確かめ

- コミット `3b220d47` の `git archive` を別名の clean-src (`clean-src-b4`) に展開し、`fs`・`rag_index_worker`・`rag_parse` を `RAG_BUILD_*` を渡して作り直した (3 分 19 秒)。`rag-backend` と `rag-index-worker` を入れ直し、`/api/fs/system/version` が `3b220d47`・`dirty: false`、2 つとも `active`。スキーマは変えていない。展開した木は消した。
- `/api/fs/ai/status` の `tools` は前と同じ 28 個。
- 会話を作らないターン (`POST /api/fs/ai/chat` に `session_id` なし) を実機のモデルで通した。出来事は `context`・`status` から始まり、`metadata`・`done` で閉じた (82 件)。ドライバーとループの道が、会話の行なしで前どおりに動く。
- **会話の続き・停止・つなぎ直しを dev の実際の会話で通す確かめはしていない。** 会話の行を作るので、共有の dev に試験の会話を書く約束を守った。道は試験が通している: 続き (`a_turn_is_opened_before_the_loop_and_written_after_it` の 2 回目のターンが 1 回目の行から前のやり取りを組み立てる・`approved_operation_session_tests`)・停止 (`stop_tests`・`a_stopped_turn_keeps_what_was_shown`)・つなぎ直し (`live_turns` の `a_returning_reader_gets_the_whole_turn_in_order`)。

## 次に確かめること

dev の画面 (`http://100.89.33.65:28080/chat`) で、使い捨ての会話に次を行う。

1. 「こんにちは」と送る。答えが出て、読み直すと会話に残り、行のタイトルが最初の文になる。
2. 続けて「今の挨拶を英語にして」と送る。前の答えを踏まえて答える (前のやり取りが渡っている)。
3. 長めの答えが出ている途中で停止を押す。止まり、読み直すと止めた所までが残る。
4. 答えが出ている途中でタブを閉じて開き直す。つなぎ直されて、続きと最後が出る。
5. ファイルを書くよう頼んでカードで止め、押す。実行され、続きのターンがその結果を踏まえて答える (B3b の確かめと同じ)。
