# ファイルのツールを `FsHost` に載せ替える (段 B3b、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の B3b (設計は §7)。調査は [ai-router-current-state-2026-11-01.md](../research/done/ai-router-current-state-2026-11-01.md) の §8。
前の段は [host-tools-contract-2026-11-01.md](host-tools-contract-2026-11-01.md) (B3a、呼び手のツールの取り決め)。呼び手を実際に渡す道は、ここで初めて付いた。

**振る舞いは変えていない。** ファイルのツール 17 個の引数・ACL の確かめ方・uuid と SHA-256 で固定するカード・読んでから編集の規則 (`safety.rs`)・読みを確認する行の `read_tool` カード・差分のプレビュー・「常に許可」の鍵・`ask_user` の pick・`present_files` のカードは、そのまま。変わったのは、誰がそれを走らせるかだけ。

## 何を変えたか

ファイルのツール (`search_rag`・`search_files`・`list_files`・`list_chat_files`・`read_file`・`open_original_file`・`inspect_file`・`grep_files`・`edit_file_replace`・`edit_file_lines`・`write_file`・`move_file`・`delete_file`・`create_directory`・`photo_search`・`save_chat_files`・`present_files`) は、組み込みのツールの表 (`tool_spec.rs`) の行ではなく、サーバー自身の呼び手 `FsHost` (`HostTools` を実装) のツールになった。ターンはアプリのツールと同じに扱う: 定義を出し、`call` で頼み、変えるツールは `Preview` でカードを作って止まり、押されたら `Execute` に `operation_ref` を付けて頼む。

| 何 | どこ |
| --- | --- |
| `FileTool` (17 個の行。`ToolSpec` と同じ形で、表から移した)・`spec_of`・`class_of`・`is_builtin_name`・`FsHost` (`for_turn`・`for_card`)・`own_hosts`・`local_host`・`run_in_process`・`execute_file_operation` | `ai_chat/fs_host.rs` (新規) |
| ツールの中身 (`dispatch_tool` の 17 個の腕) をそのまま `FsHost::run_tool` に移した | `fs_host.rs` / `tools.rs` |
| 表から 17 行と列挙の名前を外した。`ToolSpec::refusal` (スイッチと方針の判定を表の行と `FileTool` が共有する)・`tools_that_ask_first` は両方を読む | `tool_spec.rs` |
| 契約の拡張 (下)・`HostEntry::run`・`own_card`・`execute_own_operation`・`without_operation_ref`・`HostToolSet::with_host` | `host_tools.rs` |
| 種類・提供元・出どころ・実行中の 1 行・案内の文・ループ守りの本文欄を引く場所を `spec_of`/`class_of` に | `approval.rs`・`loop_guard.rs`・`runtime.rs`・`prompt.rs`・`tool_set.rs`・`subagent.rs`・`schema.rs`・`status_payload.rs` |
| ループ: 呼び手の呼び出しを、読みの確認・Web の確認・`has_read` の印の後 (ツールを走らせる所) に移した。続けて読むツールの束 (A4) が呼び手の読みも走らせる | `agent_step.rs` |
| ターンの頭で `FsHost` を作る (`own_hosts`)。選んでいるフォルダを先に求め、ターンの行を作った後にツールの組を作る | `runtime.rs` |
| タスクの子も自分の行 (子の行) で `FsHost` を持つ | `subagent.rs` |
| 押されたカードの実行: `host_call` があれば呼び手の実行 | `operations.rs` |
| 画面の型 (`chatTools.generated.ts` の並び・`hostTools.generated.ts` の新しい欄) | 試験が書き出した |
| `docs/AI_Chat.md` に「ファイルのツールは `FsHost`」 | `docs/` |

### 契約の拡張 (`host_tools.rs` の `contract`)

ファイルのツールの答えは、文字だけでは足りない (根拠のファイル・画像・件数・提示するファイルなど)。呼び手の取り決めに、どの呼び手にも要る欄として足した。どれも省ける (既定が空)。

- `HostToolOutcome::Done`: `sources` (答えの根拠)・`images` (モデルに見せる画像)・`data` (結果のほかの欄。画面のイベントにそのまま出る。`Execute` で承認されたカードには、呼び手が「何をしたか」を言う)。
- `HostToolOutcome::Failed`: `message_without_content` (読みを確認する行へは、ファイルの中身を引いた文。編集が合わなかったときの近傍の引用)。
- `ApprovalCard::fields`: 呼び手が自分の描き方を登録した `kind` のカードが描くための欄。
- `HostToolOutcome::Done` を `Preview` への答えにしてよい: 承認するものが無い (フォルダが既にある、など)。カードは作らない。`create_directory` が要る。B3a の「`preview` に `done` は形違い」を、この意味に変えた。
- `HostTools::in_process()` (既定は偽): サーバー自身の呼び手 (ファイル)。次の 4 つが変わる。

  1. 呼び出しに時間の上限を付けない (組み込みだったときも付いていなかった)。
  2. カードは、呼び手が名指しした `kind` (`edit_file_replace` など) で出し、「常に許可」はその `kind` を覚える (アプリのカードの `host:<id>:…` にしない)。
  3. 押されたカードは、ターンの外で作り直した呼び手 (`local_host`) が実行する。再起動の後でも押せる (呼び手のつながりを覚えない)。
  4. 読みを確認する行の `read_tool` カードは、ループが先に出す (鍵は行ごと、SD-73)。

## 判断

- **カードは今のカードのまま、`host_call` を足す。** `Preview` は今の確認待ちの操作 (`operation_id`・`kind`・`arguments`・`target`・`expected_*`・`preview`) を丸ごと作り、`ApprovalCard::fields` に入れる。ループはそれを `pending_operation` として登録し、`host_call` (`host`・`tool`・`call_id`・`operation_ref`) を足す。画面は `kind`・`operation_id`・`preview` を読むだけなので、そのまま描く。`call_of`・`named_row`・`record_card_outcome` も `kind` と `target` を読むので変えていない。
- **`operation_ref` は固定した欄の JSON。** `operation_id`・`kind`・`target`・`expected_sha256`・`expected_absent`・`create_plan`・`created_at` (小さい)。引数 (`write_file` の本文など、大きい) は入れず、押したときにカードの `arguments` から戻す。カードを保存する行が大きくならない。プロンプトは「その id を `operation_ref` にする」と書いていたが、id だけでは `FsHost` が固定した欄を取り出せない (カードは押されたときに取り出されて消える) ので、固定した欄そのものにした。ref はサーバーが持つ登録の中にしかなく、画面に出す写しからは外す (`without_operation_ref`)。
- **旧い形のカードは押せない。** `host_call` の無い (B3b より前に登録した) ファイルのカードは「unsupported operation kind」になる。移行のコードは書かない方針 (カードの有効期限は 6 時間)。
- **ツールの行は `FileTool::spec` に置いた (表と同じ `ToolSpec`)。** ループが種類・本文欄・案内の文・実行中の 1 行を引く場所は多く (10 か所)、`HostToolSpec` にそれぞれ足すより、ひとつの引き方 `spec_of` に寄せた。ループが `ai-harness` に移る (B5) とき、`FileTool` の行はファイルの側 (`fs`) に残り、ループは `HostToolSpec` の欄を読むことになる。その入れ替えは B5 の仕事 (残したこと)。
- **`HostToolSet::new` は、サーバー自身の呼び手にだけファイルの名前を許す。** ほかの呼び手が `read_file` などの名前を付けるのは断る (`host_tool_name_taken`)。表の 21 個と `FileTool` の 17 個の名前は、互いに重ならない (試験)。
- **ツールの並びが変わった: 組み込み → MCP → ファイル → アプリ。** 表から行を外したので、ファイルのツールの定義は組み込みの後ろに来る (B3a の「定義を組み込みの後ろに足す」のとおり)。プロンプトの案内の文も、カードが出るツールの一覧も、ファイルのツールが先になった。一覧の 1 か所だけ順が変わる: `save_chat_files` が `create_directory` の次に来る (前は `cover_music` の次)。意味は変わらない。
- **`tool_reads` の印は前のまま。** 編集の失敗が本文を引用するので、読むツールと編集のツールは呼ぶ前に `has_read` を立てる。ファイルのツールの行は `reads: true` (読む・編集する) / `false` (移動・削除・フォルダ・保存・提示) で、前と同じ分け。
- **続けて読むツール (A4) はそのまま。** 呼び手の読み (`FsHost`) は、束の中で `HostEntry::execute` を同時に走らせる。呼び手のアプリが渡したツールは、前のまま 1 つずつ。

## 試験

- `cargo test -p fs --lib ai_chat`: 404 件通過 (前 399 件)。新規 5 件は `fs_host.rs`:
  - 呼び手が出すツールとその欄 (`approval`・`reads`・`preview`・`defer`)・別の呼び手がファイルの名前を取れない。
  - カードは今のカード: `kind` が `write_file`・鍵は `kind`・`host_call` と固定した欄 (引数と `preview` は入らない)・画面の写しには `operation_ref` が無い・押すとターンなしで実行・「常に許可」は `kind` でだけ通り `host:fs:…` では通らない・フルアクセスで通る。
  - `Preview` への `Done` (フォルダが既にある) はカードなし・失敗はツール自身の文・読みの欄 (`raw`・`file_count`・`presented_files`) が結果に出る。
  - タスクの子: `explore` は読むツールだけ、`general` は編集も、`present_files` は子に渡さない。
  - 1 ターンを通す: ファイルのツールが組み込みの後ろに並ぶ・フォルダを作るカードでターンが止まる・実行中の 1 行 (`target: /bob/memo`)・押すと作られる・「常に許可」では同じターンの中で作って続く。
- 移す前からある試験が、そのまま (呼び出しの入り口だけ `FsHost` を通る形で) 通る: `operations` の `create_directory_tests`・`hidden_name_tests` (権限と隠し名)・`approval` の `read_confirmation_tests` (読みを確認する行)・`agent_step` の A4 の試験・`followup`・`loop_guard`・`prompt`・`schema`・`mcp` など。`dispatch_tool` は、ファイルのツールの名前を `FsHost` (`run_in_process`) に渡す。ループの外から名前で呼ぶ入り口 (試験・承認された読みのカード) として残した。
- 直した試験: 表の並びを前提にしていた 7 件 (`tool_spec` の提供元・読みの一覧・カードが出るツール・方針・案内の文・型の生成、`yt_dlp` の方針)・B3a の「形違いの答え」(`Preview` を `Execute` に返す形に)・ループの試験のツールの組に `test_files`。
- `cargo test -p fs --lib` 全件: 1646 件通過、12 件失敗。2 件は前から落ちるもの (`pdftotext_and_soffice_give_the_text_through_the_converter`・`a_child_cannot_read_the_workers_environment`)、1 件はディスクの空きに依るもの (`a_job_reserves_the_disk_until_its_work_is_over`、B2b の prs にある)、9 件は音楽・吹き替え・`remote_ai` の試験で、全件を並べたときだけ落ち、`cargo test -p fs --lib services::user_jobs` で流すと通る (ディスクの 1 件を除き 67 件)。`ai_chat` とは関係が無い。
- `cargo clippy -p fs --all-targets -- -D warnings`: 前から落ちる `subtitle_translate.rs` の `await_holding_lock` 1 件だけ。
- 画面: `tsc -p tsconfig.app.json --noEmit` 0 件。`vitest run src/components/AIChat` 236 件通過 (`traceTimeline.test.ts` が `chatTools.generated.ts` の全部のツールに名前の訳があることを見ている)。
- `rag-core` は変えていない。

## 残したこと・気づいたこと

- **ループは、種類・本文欄・案内の文を `spec_of` で引く (`FileTool` の行を含む)。** B5 で `ai-harness` に移すときは、`HostToolSpec` にその欄 (本文欄・案内の文・実行中の 1 行の引数・同時に走らせてよいか・根拠の扱い) を足し、ループがそれを読む形にする。ファイルのツールの `loop_guard.rs` の未完了の台帳 (`FileOperationLedger`) は、ファイルの操作の名前と引数 (`write_file_destination`・`directory_target`) を知っていて、これもファイルの側 (`fs`) に残る部分。
- 呼び手が渡したツール (アプリのもの) は、まだ続けて読むツールの束に入らず、`task` の子にも渡さない (B3a のまま)。
- 画面は、種別 `host_tool` のカードを描かない (F4)。ファイルのカードは今の `kind` のカードとして描くので、画面は変わらない。
- 並びの変更のほかに、`ToolSet::for_turn` (試験用) はファイルのツールを含む。

## 画面の前後の比較 (e2e)

`e2e/build.sh` で前 (`43ba40b1~1`) と後 (`43ba40b1`) のコミットを別々に作り、チャットの場面 (`ch-*`) を暗い・明るいで撮って `compare.mjs` で比べた (API は模擬)。画面のソースは変えていない (型の生成物を直しただけ) ので、差は出ないはずで、そのとおりだった。

- 比べられた 19 ファイル (`ch-guide`・`ch-instructions`・`ch-instructions-mobile`・`ch-thread`・`ch-trace`・`ch-question`・`ch-ops` (確認待ちのカード・差分・移動・削除)・`ch-media`・`ch-files`・`ch-attachments`・`ch-question-mobile` の両テーマ、一部) は、要素の数が同じで、差はスクロールバーのつまみの位置 (`ui-oscroll-thumb`、前から出る揺れ) の 2 件だけ。カードの描き方に差は無い。
- 撮れなかった場面 (`ch-composer`・`ch-embedded`・`ch-embedded-drawer`・`ch-empty-mobile`・`ch-guide-mobile`・`ch-mobile`・`ch-stream-running`・`ch-stream-status`): ホストの負荷が高いときに「会話の行が出ない」で時間切れになった (`ch-mobile` は負荷が下がってからも、前のビルドでも同じに落ちた)。変更した版にだけ落ちるのではない。これらは確認待ちのカードの場面ではない。
- 画面 (`apps/frontend-web/`) のソースは変えていない (型の生成物 2 つだけ)。撮った PNG とビルドは消した。

## dev での確かめ

- コミット `43ba40b1` の `git archive` を別名の clean-src (`clean-src-b3b`) に展開し、`fs`・`rag_index_worker`・`rag_parse` を `RAG_BUILD_*` を渡して作り直した (2 分)。`rag-backend` と `rag-index-worker` を入れ直し、`/api/fs/system/version` が `43ba40b1`・`dirty: false`、2 つとも `active`。スキーマは変えていない。展開した木は確かめた後に消した。(最初のビルドは `RAG_BUILD_COMMIT` を書き間違えた版で、作り直した。)
- `/api/fs/ai/status` の `tools` は前と同じ 28 個 (ファイルのツール 17 個が先頭に並ぶ)。
- **編集と移動のカードを dev で実際に通す確かめは、できなかった。** dev の無認証の `POST /api/fs/ai/chat` と `POST /api/fs/ai/operations/execute` は、共有の dev への書き込みとして、この環境の分類器が拒否した (`dev-app-isolated-cdp-check.md` にある。書き込みの確かめは e2e の模擬で行う方針)。カードを作って押す全部の道は、試験が通している (上の「試験」。`create_directory` は実際に作る、`write_file`・`move_file`・`delete_file`・編集は ACL・固定・読んでから編集の試験が `FsHost` を通る形で通る)。

## 次に確かめること

dev の画面 (`http://100.89.33.65:28080/chat`) で、次の順に押して確かめる。ファイルを書き換えるので、使い捨てのフォルダで行う。

1. 「/<使い捨て>/memo.txt に『こんにちは』と書いて」: 書き込みのカードに差分が出て、押すとファイルができる。
2. 続けて「memo.txt の『こんにちは』を『さようなら』に置き換えて」: 先に読んでから (`read_file`)、編集のカードに差分が出る。
3. 「memo.txt を /<使い捨て>/old に移して」(フォルダが無ければ、先に `create_directory` のカードが出る)・「memo.txt を消して」: それぞれのカードが出て、押すと実行される。
4. 「常に許可」を押した後の同じ種類のカードが、確認なしに実行される (鍵は種類のまま)。フルアクセスでも通る。
5. サーバーを再起動して、押していないカードを押しても実行される (呼び手のつながりを覚えていない)。
