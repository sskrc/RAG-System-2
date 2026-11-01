# 外部 MCP: 一覧の取り直しで待たせない・つなぎっぱなし・結果の画像と音声 (段 A6、2026-11-01)

方針は [ai-router-2026-11-01.md](../plan/done/ai-router-2026-11-01.md) の A6。調査は [ai-router-current-state-2026-11-01.md](../research/done/ai-router-current-state-2026-11-01.md) の §5。
前の段は [chat-document-text-2026-11-01.md](chat-document-text-2026-11-01.md) (A5)。A4 の報告 ([chat-parallel-reads-2026-11-01.md](chat-parallel-reads-2026-11-01.md)) が「MCP のツールを並列に入れるには `readOnlyHint` が要る」と残したので、その分もここで扱った。

## 何が起きていたか

- 一覧の取り直しが、ターンのツールの組み立てを止めた。`refresh_lock` の中で全部のサーバーを 1 つずつ回り、遅いサーバーが 1 つあると、ターンはその合計を待った。
- つなぎっぱなしにしなかった。一覧の取得も呼び出しも、毎回クライアントを作って閉じた。`stdio` のサーバー (`npx` で取るものなど) は呼び出しのたびにプロセスを起動して終えた。
- 結果はテキストのブロックだけを取り込み、画像と音声のブロックは捨てた。
- MCP のツールは、読むものでも 1 つずつ走った。

## 変えたもの

| 何 | どこ |
| --- | --- |
| **一覧**: `tool_definitions` は、前の一覧があれば (期限が切れていても) すぐ返し、裏で取り直す。一覧がまだ無いとき (起動後の最初・定義を変えた直後) だけ待つ。そのときもサーバーを同時に問い合わせ (`join_all`)、サーバーごとに `AI_MCP_TIMEOUT_SECONDS` で打ち切るので、全体もその秒までになる。呼び出し (`call_tool`・カードの実行) がツールの名前を引くときも同じ。答えなかったサーバーは `errors` に載る | `ai_chat/mcp.rs` (`listed`・`refresh`) |
| **つなぎっぱなし**: サーバーごとの「場所」`McpSlot` にクライアント `McpConnection` を 1 つ持つ。一覧も呼び出しも `with_client` を通って同じつなぎを使う。同じサーバーのつなぎを同時に作らない (場所の lock を、つなぎを作る間持つ)。使われないまま `AI_MCP_IDLE_SECONDS` (新しい env、既定 300) 経ったら閉じる。定義が変わったら次の使用で新しい定義につなぎ直し、定義から外したサーバーは一覧の取り直しで閉じる | 同上 (`McpPool`・`watch_idle`) |
| **つなぎ直し**: 10 秒以上使われていないつなぎは、使う前に `ping` する。つなぎが切れていたら (`is_connection_error`)、閉じて 1 回だけつなぎ直す。つなぎ直して**送り直す**のは、サーバーに届かなかったと言える失敗 (`not_delivered`: 書き込みの失敗・セッション切れ) と、何度やっても同じ読み取り (一覧・`resources/read`・`prompts/get`・`readOnlyHint` のあるツール) だけ。届いたかもしれない書き込みのツールは、起きたとおりエラーで返す | 同上 (`with_client`) |
| **stdio の掃除**: `StdioRun` (`rag-mcp` の残りを止める数え) をつなぎが持つ。つなぎを閉じて、動いている stdio のサーバーがなくなったら止める。監視役 `watch_idle` はつなぎを弱い参照でだけ持つので、別の道で閉じたつなぎの掃除を、次に監視役が起きるまで遅らせない。起動の作り (環境を空にする・`setpriv`・名前空間・`rag-mcp`) は触っていない | 同上 |
| **画像・音声**: 結果の画像と音声のブロックを取り込む。画像は、サーバーの形のままでなく、変換用の利用者の ImageMagick が作り直した JPEG (`image_copy::from_bytes`、長辺 1536px、メタデータなし) を、ターンの assistant の行の添付 `mcp-image-<n>.jpg` として置く。ターンの行が画像を読めるなら、同じ JPEG をモデルに画像として渡す (`llm_images`、`open_original_file` と同じ渡し方)。読めない行には `chat:<id>` を `open_original_file` に渡すよう書く。音声は、先頭のバイトが WAV・Ogg・FLAC・MP3・AAC・MP4・WebM のどれかのときだけ、その種類で添付 `mcp-audio-<n>.<拡張子>` にし、モデルには場所だけを渡す。画面には、既存の `generated` (`output=chat` の生成と同じ) として出す | 同上 (`file_media`・`McpSink`) |
| 結果の `raw` と記録のトレースには、画像と音声の base64 を入れない (長さだけ) | 同上 (`strip_media_data`) |
| **カードの実行**: カードを押した実行 (`run_operation`) は、カードの載っている行を `message_holding_card` で引いて、そこに置く。自動で走るカード (フルアクセス・「常に許可」) はターンの行に置く。置いたファイルは結果の `generated` に入り、記録のカードにも入る (再読み込みで出る)。`execute_pending_operation_in` を足した (元の関数は試験用に残した) | `ai_chat/operations.rs`・`approval.rs`・`runtime.rs`・`persistence.rs`・`stores/ai_chat_store.rs` |
| **並列**: ツールの一覧で `readOnlyHint` を `mcp.read_only` に写し、`McpToolMapping::read_only` に持つ。`McpHost::runs_alongside` が「読むだけと言い、かつ確認なしで動く」ツールだけを返し、`agent_step.rs` の `runs_alongside` が、ループが読み込んでいて番人が拒んでいないものを、A4 のまとまりに入れる | `ai_chat/mcp.rs`・`mod.rs`・`agent_step.rs` |
| 設定 `AI_MCP_IDLE_SECONDS` を設定の表・参照用 TOML・文書に足した。周りの `AI_MCP_*` と同じく `settings!` の行にはせず、`mcp.rs` が `common::env` で読む (core は触っていない) | `setup/host/10-settings.sh`・`docs/settings-reference.toml`・`docs/AI_Chat.md` |

## 判断

- **サーバーごとに順に流さない。** `rust-mcp-transport` の stdio・SSE は要求の id で返事を結び付けるので、1 つのつなぎで同時の呼び出しができる。指示は「できないなら順に」だったので、順に流す仕組みは入れていない。
- **ヒント (`readOnlyHint`) だけでは並列に入れない。** ヒントはサーバーの言い分で、信用は管理者の「確認なしで動かす」の決めにある。カードになるツールは並べても返事が同じカードで、そこでターンが止まる。
- **画像は変換した JPEG だけを残す。** サーバーが送った画像の形のままだと、モデルのサーバーもブラウザも、MCP サーバーが書いたバイト列を読む (SC-25 と同じ欠陥)。置くのも見せるのも、こちらの変換器が書いた形にした。変換できない画像は、置かずに理由を結果に書く。長辺 1536px に縮むので、画面で見る画像も縮んだ形になる。
- **音声は中身で種類を決める。** サーバーの言う `mimeType` を信じると、HTML や SVG を `audio/*` のふりで置けてしまう。種類が分からない音声は置かない。
- **カードの実行ではモデルに画像を直接渡さない。** カードを押した実行は、ターンの外 (モデルの行も要求の中に無い) で走る。置いたファイルの `chat:<id>` を結果に書くので、次のターンのモデルが `open_original_file` で見られる。自動で走るカードも同じ (実行の道が同じ関数のため)。
- **送り直しは「届かなかった」と読み取りだけ。** サーバーが死んだ後に書くツールを送り直すと、メール送信のような呼び出しが 2 回走りうる。試験で、実行中に死ぬ読み取りは送り直され、書くツールは 1 回だけでエラーになることを固定した。

## 試験

- `cargo test -p fs --lib mcp` 26 件 (新規 10 件。標準ライブラリだけで書いた小さな stdio の MCP サーバー (Python) を試験が起動する。ImageMagick が無いホストでは画像の 3 件は何もせず通る):
  - `a_server_is_started_once_and_kept`: 一覧 1 回・呼び出し 3 回で起動は 1 回。ホストを閉じるとプロセスが終わる。
  - `an_old_list_is_not_waited_for_and_the_servers_are_asked_together`: 期限切れの一覧は 0.7 秒未満で返り、裏で取り直しが済む。一覧が無いときは、1.2 秒かかるサーバー 2 つを 2.2 秒未満で待つ (順に回れば 2.4 秒以上)。
  - `an_idle_connection_is_closed`: 使われないつなぎは閉じ、次の呼び出しで起動が 2 回目になる。
  - `a_server_that_died_is_opened_again`: 休んでいる間に死んだサーバーへの呼び出しは新しいサーバーに届く。実行中に死んだ読み取り (`readOnlyHint`) は送り直されて答え、書くツールは 1 回で終わってエラーになり、その次の呼び出しは新しいつなぎで動く。
  - `only_a_tool_that_reads_and_is_not_asked_runs_alongside`・`an_mcp_tool_that_only_reads_runs_alongside` (`agent_step`): 並列に入るのは、読むと言い、確認なしで動き、ループが読み込んでいるツールだけ。書くツール・カードになるツールで区切られる。
  - `a_pictures_and_sounds_of_a_result_are_filed_in_the_conversation`: 画像が変換器の JPEG・音声が WAV として会話のファイルになり、ディスクの中身を確かめる。`raw` に base64 が無い。変換できない画像は置かれず理由が出る。置き先が無いとき・口が無いときは「取り込めません」と出る。
  - `a_picture_is_shown_to_a_row_that_takes_images`: 画像を読める行にだけ、変換した JPEG がモデルへ渡り、音声は渡らない。
  - `a_card_that_is_run_files_the_result_under_its_message`: カードは押すまで走らず、押すとその行に置かれ、起動は一覧と同じ 1 回。
  - `a_sound_is_known_by_its_bytes`: HTML・SVG・スクリプト・PNG は音声にならない。
- `cargo test -p fs --lib ai_chat` 382 件。`stores::ai_chat_store` 23 件 (`message_holding_card` を足した)。`persistence` の `a_cards_outcome_reaches_the_record` が `generated` を確かめ、`approval` の `outcome_fields_reach_the_tool_event` が結果への持ち上げを確かめる。
- `cargo clippy -p fs -p rag-core --all-targets -- -D warnings`: 前から落ちる `subtitle_translate.rs` の `await_holding_lock` 1 件だけ。
- `scripts/check-settings-registry.sh`: 全部 OK。`./async-setup.sh settings --toml` と `docs/settings-reference.toml` の差は 0。

## 残したこと・気づいたこと

- **カードを押した画面は、再読み込みするまで、置いたファイルを描かない。** `useOperationApprovals.ts` が結果の `generated` を読まないため。サーバーは `generated` を返し、記録のカードにも入れているので、再読み込みでは出る。画面の側 (F3 が書き換え中のファイル) で `result.generated` をカードの `generated` に入れれば、すぐ出る。
- **root で動くときの確かめは、この段では行っていない。** 試験は一般の利用者として走り、`rag-mcp` への替え・`setpriv`・名前空間の起動の作りは変えていない (`stdio_env_tests` は前のまま通る)。dev の実機では、起動のたびの掃除が、つなぎが閉じたときの 1 回になったことを確かめる必要がある (下)。
- つなぎっぱなしの間、同じ利用者 `rag-mcp` の別のサーバーのプロセスは、互いの `/proc/<pid>/environ` を読める範囲が、同時に動いていた間と同じだけ長くなる (前は呼び出しの間だけ)。サーバーの env に秘密を置く配置は、サーバーごとに利用者を分けるまで同じ前提。
- バックエンドが落ちたときの `stdio` のサーバーは、標準入力が閉じて終わるのが普通。終わらないものは、次に最後のつなぎを閉じたときの掃除で止まる。起動時の掃除は足していない (`what_a_server_leaves_is_swept_after_the_last_one` の数え方を変えるため)。
- 画像の格子 (`structuredContent.images` の URL。SearXNG の形) は今までのまま。URL の画像は取り込まない。
- 設定の画面には `AI_MCP_IDLE_SECONDS` を出していない (周りの `AI_MCP_*` と同じ)。

## dev での確かめ

- コミット `110aa9d5` の clean-src (`git archive HEAD`) から `fs`・`rag_index_worker` を作り直し (2 分 33 秒)、`rag-backend` と `rag-index-worker` を入れ直した。`/api/fs/system/version` が `110aa9d5`・`dirty: false`。スキーマは変えていない。
- root で動く本物の `rag-mcp` の道で、試験用の stdio サーバー (この段の試験のものと同じ Python) を `AI_MCP_CONFIG_JSON` に一時的に入れ、`AI_MCP_IDLE_SECONDS=25` にして確かめた (確かめた後、`backend.env` を元に戻し、置いたファイルを消した)。`/ai/status` の呼び出しで一覧が取られ、`ps -u rag-mcp` にプロセスが 1 つ (`start` 1 回・`list` 1 回)。続けて `/ai/status` を呼んでも起動は増えず、最後の使用から 25 秒余りで、サーバーが閉じて `rag-mcp` のプロセスが 1 つも残らなかった。
- 呼び出し (`tools/call`) と画像の取り込みを、dev の会話で通す確かめは行っていない。dev の DB に試験の会話を書かないため。上の試験が、同じ経路を一般の利用者の権限で通している。

## 次に確かめること

- 画像を返すツールを持つ MCP サーバーを設定した環境で、画像の結果が会話のファイルとして出て、画像を読める行のモデルがその中身を答えること。
