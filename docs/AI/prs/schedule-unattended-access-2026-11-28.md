# 定期実行は書き込み・削除・移動以外を確認なしで動かし、許した場所には書き込みも許す (2026-11-28)

方針: `schedule-unattended-access-2026-11-28.md` (plan)。コミット `706780e8`。
`chat-design-memory-schedule-2026-11-23.md` の S1 の決め「定期実行の権限は `ask`」を覆した。

## 変えたこと

### エンジン (`chat/harness`・`src/ai_chat/turns`)

- `ApprovalPolicy` に `unattended: Option<Unattended>` を足した。`Unattended.writable` は書き込みを許す場所。
- 無人のモードでは、`auto_reason` がどの種類も通す (`unattended`)。止めるかどうかはカードを見る `holds` が決める。
  - 質問と `owner_only` のカードは、どの方針でも止める。
  - 無人のモードでは、カードの `writes` (書く・消す・動かす場所) が全部、許した場所の下にあるときだけ通す。`writes` が空なら止める。
  - `code_sandbox_save` は保存先のフォルダを書く場所とみなす。
  - 比べ方は、パスを `/` で区切って段ごとに前方一致させる (`is_under`)。`/a` は `/ab` を含まない。`.`・`..` の段は、どこにも含まれない。
- 無人のモードでは質問を渡さない。プロンプト (`approval_instruction`) も、無人の文と、許した場所の文にした。
- アプリのカード (`HOST_TOOL_KIND`) も、`fields` の `writes`・`owner_only` をカードに写す。
- 送る形 (`TurnBody`) を変えた。
  - `approval_mode` に `unattended` を足した。
  - `writable_places` を足した (16 個まで、`/` から始まる 1024 バイトまで、無人のときだけ)。
  - 無人のモードは、フルアクセスと同じく、トークンの `skip_confirmation` の門を通る。

### fs (`src/ai_chat`)

- ファイルの道具のカードに `writes` を付ける (`card_writes`)。
  - `write_file`: 作る/書くパス。
  - 編集 2 種・`delete_file`: 対象。
  - `move_file`: 元と、解決した行き先。
  - `create_directory`: 作るパス。
  - `save_chat_files`: 保存先。
  - どれも実行のときと同じ解決 (`normalize_virtual_path`、名前を根から辿る) である。変える道具で場所が分からないときは、空にする (許さない)。
- `ChatRequest.unattended` を足した。`#[serde(skip)]` なので、クライアントは付けられない。定期実行 (`run_schedule`) だけが、予定の `writable_places` を付ける。
  - `Approval::of` は、管理者の `ai_chat_full_access_enabled` か、線の `skips` が切れていれば、今までどおり `ask` で送る。
- 定期実行のターンにはブラウザの道具を渡さない (タブが無い)。

### 予定

- 表 `ai_chat_schedules` に `writable_places` (JSON の配列、既定 `[]`) を足した。
- 入力の検査 (`writable_places_of`) は次のとおり。
  - 正規化して重複を除き、ほかの場所の下にあるものは落とす。`/` があれば `/` だけにする。
  - `/` から始まらないもの、`.`・`..` のあるもの、16 個を超えるものは断る。
- 更新で `writable_places` が無ければ、今の値を残す。
- `schedule_create` に `writable_places` を足した。許可を含む作成のカードは `owner_only` で、キーも別 (`schedule:schedule_create:writes`) にした。フルアクセスの入力欄・「常に許可」・定期実行の中のどれでも自動では動かない。
  - カードの警告に、確認なしで動くもの (Web 検索・HTTP・MCP・ダウンロードや生成・子のタスク、読んだあとの Web 検索など) を書いた。詳しい欄には権限の行を出す。
- `ChatSchedules.unattended` (管理者の切り替え) を足した。画面はこれで「いまは全部カード」と言う。
- 知らせの文 (`scheduled_note`) を、新しい動きに合わせた。

### 画面 (`ChatScheduleDialog`)

- 作成・編集の欄に「権限」を足した。
  - 確認なしで動くものと、カードで待つものの説明。
  - 3 つから選ぶ。書き込み・削除・移動は確認する (既定)・選んだ場所の中だけ許す・フルアクセス。
- 場所はアプリのピッカー (`ChatHost.PlacePicker`) で選ぶ。ピッカーが無いアプリでは、パスを打つ。
- 「パスで覚える。名前を変えたり動かしたりすると外れる」と書いた。フルアクセスには警告を出す。管理者が切っているときは、その旨を出す。
- 一覧には予定ごとの権限を 1 行で出す。有効・無効のチェックも `writable_places` を送り直す。
- チャットの文言は特定のアプリの言葉を使わない決まりなので、画面の語は「フォルダ」でなく「場所」にした (`locales.test.ts`・`appWords.test.ts`)。

## 試験

- `cargo test -p ai-harness --lib`: 279 件通る。足した試験は次のとおり。
  - `an_unattended_turn_holds_only_what_writes_outside_its_places`
  - `a_place_holds_what_is_under_it_segment_by_segment`
  - `an_unattended_turn_runs_cards_but_writes_only_where_let` (ターン 1 回を通して、書かないカードは動き、許可の外はカードで止まり、許可の中は動く)
- `cargo test -p fs --lib`: 1602 件中 1601 件通る。落ちた `a_program_is_held_to_its_room_and_its_time` は、負荷の下の時間の試験で、単独では通る。足した試験は次のとおり。
  - `a_schedules_run_is_unattended_and_a_client_cannot_ask_for_it`
  - `a_card_that_changes_the_files_says_where` (変える道具は全部、場所を言う。言えなければ空)
  - `the_folders_a_run_may_write_are_checked`
  - `a_schedule_that_writes_is_a_card_only_the_owner_runs`
  - `the_places_a_run_may_write_are_kept`
  - `a_schedule_runs_in_its_conversation_and_leaves_it_unread` に、無人のモード・ブラウザなし・場所が届く・管理者が切ると `ask`、を足した。
- `cargo test -p rag-core -p ai-host-contract`: 通る。`chatApi.generated.ts` を生成し直した。
- clippy (4 クレート): 警告 0。
- vitest: 落ちたのは `unusedExports` の 2 件 (前からのもの) だけ。`chatScheduleDialog.test.tsx` に 2 件足した。
- tsc: 通る。
- e2e (`checks/chat.mjs`): `schedule-permissions` を足した。実際の Chrome で、一覧の権限・説明・選んでいる権限・フルアクセスの警告・保存で `["/"]` が送られることを確かめた。`input-suggestion` も通る。

## dev に入れた (2026-11-28)

- `706780e8` を `clean-src` に置き、`cargo build --release --locked --workspace --bins` を組んだ (3 分 14 秒)。
- 走っているターンが 0 件なのを確かめてから、`rag-backend`・`rag-index-worker` を止めた。
- `metadata.db` を `metadata.db.bak-unattended-access-2026-11-28` に写し、`ai_chat_schedules` を組み直した。
  - 写しで先に試した。
  - 手順: `legacy_alter_table=ON` で古い表の名前を変える。索引を消す。schema の定義で作る。共通の列を写す。古い表を消す。索引を作り直す。
  - 結果: 1 行そのまま、schema の定義と一致、`foreign_key_check` は空、`integrity_check` は ok。
- 起動のあと、再起動の回数は 0 で、schema の食い違いは出ていない。
- demo には入れていない。入れるときは、同じ表の組み直しが要る (新しいバイナリは古い表の DB を開かない)。

## 残り

ログインした dev で、実際の予定を流して確かめていない。試験用の管理者のパスワードが手元に無かったため。
