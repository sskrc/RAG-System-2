# dev の実機で、チャットサーバーへつなぎ替えたチャットを確かめた (S4、2026-11-14)

方針は AI-Router のリポジトリの `chat-product-split-2026-11-07.md` の S4 の行です。前の段は [ai-chat-turns-s3-2026-11-13.md](ai-chat-turns-s3-2026-11-13.md) (つなぎ替え) で、チャットサーバーの dev は ai-chat の `chat-product-split-i2-2026-11-14.md` (作った記録) と `chat-product-split-fx1-2026-11-14.md` (承認した `run_code` の直し) です。

この段はコードを変えていません。`ai-chat-dev` と `rag-system-dev` を HEAD から作り直し、本物のモデルとデータで道具を動かして、見えた事実を並べました。**直していない不具合が 5 つあります** (下の「見つけた不具合」と、調査の文書 [ai-chat-dev-s4-findings-2026-11-14.md](../research/done/ai-chat-dev-s4-findings-2026-11-14.md)。うち 3 つは、利用者がチャットを使うときにすぐ当たる)。秘密 (トークン) は、この文書にもコミットにも書いていません。

## 先に結論

- 動いたもの: ファイルを変える道具の確認待ちのカード (承認・却下・「常に許可」・フルアクセス・再起動をまたぐ)・read 強制・バックアップ・`ask_user` (`pick` つき)・`copy_to_chat` → `run_code` → 図 (確認の道でもフルアクセスでも)・`web_search` (読んだ後はカード)・文字起こし・動画の場面・つなぎ直し・止める・短いトークンの期限をまたぐターン・M2 の守り・秘密が出ないこと。
- 動かなかったもの:
  1. **読むツールの結果の本文が、モデルに届かない** (不具合 1)。`list_files`・`read_file`・`search_rag` は動くが、モデルが受け取るのは「実行した」という印だけで、モデルは中身を知らずに作り話をする。AI-Router の接続の既定 (読み取りの確認) の下では、どの許可の形でも同じ。
  2. **`save_chat_files` のカードは実行できない** (不具合 2)。図をフォルダに保存する道具の道は通らない。画面の「フォルダに保存」のボタンは通る。
  3. **dev の画面 (Vite) で、チャットのタブが開かない** (不具合 3)。S2 を dev に入れた時 (11-13 22:28) からのもの。本番のビルドは開く。
- 方針の S4 の行の「置き場の CSV を会話のファイルにして `run_code` で図にし、その図をフォルダに保存する」は、**図を作るところまでは確認の道で通り** (FX1 の直しが効いている)、**保存は画面のボタンで通った** (道具では通らない)。

## やったこと

### 1. `ai-chat-dev` を ai-chat の HEAD (`0083401`) から作り直した

- ソース: I2 の置き場 `~/ai-chat-dev-2026-11-14-clean` の追跡ファイルを消し、ai-chat の `0083401` の `git archive` を展開して 1 つのコミットにした (`git ls-tree -r` が `0083401` と一致)。設定 (`ai-chat-deploy.toml`・`ai-chat-dev.toml`・秘密のファイル)・`vendor/`・`.assets-cache/` は I2 のまま。
- `./ai-chat-setup.sh --dev` を流し直した (1 分 12 秒。Rust のビルドは 47 秒)。コンテナは作り直していない (許可はバイナリ・DB・サービス・設定まで)。`chat.db` の形は変わっていないので、トークンは残った。
- **アプリのトークン `rag-system-dev` は作り直していない** (頼まれた手順との違い)。I2 のトークンが生きていて、方針 (接続 `router`・組み込みの提供元 5 つ・ファイル 1 GiB・`skip_confirmation`・`session_tokens_per_user` 256) が `GET /v1/capabilities` で I2 と同じと確かめられ、`rag-system-dev` の 3 か所の値とも指紋が一致したため。`admin` と外部 API の接続は入っていない。
- 確かめ: ユニット (`ai-chat`・`caddy`・`ai-chat-loopback-guard`・`ai-chat-sandbox-broker.socket`・`docker`) は active、`systemctl --failed` は空、実行ファイルは 08:20 のもの、`/healthz` 200、管理の口の `/favicon.ico` は 204 (FX1 の直し。前は 401 と WARN)。

### 2. `rag-system-dev` を RAG-System の HEAD (`59f93018`) から作り直した

- ビルド: 作業ツリーに他の人の書きかけ (ステージ済みの削除 3 つと追跡外の `apps/*`) があるが、`scripts/build-info.sh` は `RAG_BUILD_DIRTY=0` を言う (バックエンドの材料は HEAD と同じ)。S2 と同じ形 (利用者 `rag-dev-build`・`cargo build --release --locked --workspace --bins`) で 2 分 20 秒。
- **DB の作り直し** (`router_file` → `server_file`): `rag-backend` と `rag-index-worker` を止め、`metadata.db` を `sqlite3.backup` で `metadata.db.bak-s4-2026-11-14` に写し、新しいファイルに `stores/schema/metadata.sql` を流して、行を写した (使い捨ての台本。コンテナの `/root/dbcopy-s4/copy_rows.py`。リポジトリには入れていない)。
  - trigger 32 本を外して写し、同じ DDL で付け直した。スキーマの初期の行は消してから写した。`WITHOUT ROWID` の表は rowid 無しで、FTS5 の表は自分の列で写した。
  - **会話の表 (`ai_chat_*` の 6 つ) は写していない** (S3: 前の形の会話とカードは読まない)。消えたのは会話 92・メッセージ 278・添付 93・カード 1。ほかの 48 の表は全部の行を写した (`inodes` 118 行)。`foreign_key_check` は空、`integrity_check` は ok。
  - 先に写しで試してから本番に流した。
- 設定の 3 か所 (`rag-dev.toml`・`/etc/rag-system/backend.env`・設定のデータベース) は、I2 が置いた値のまま (トークンを作り直していないため)。3 か所とチャットサーバーのトークンが同じ値であることを、指紋で比べた。
- 再起動: `rag-backend`・`rag-index-worker`・`rag-frontend-dev`。
- 確かめ: `GET /api/fs/system/version` は `commit: 59f9301878d20727d94eae0cc1aa18985ecf0fce`・`dirty: false`。`/api/fs/system/services` は `office`・`qdrant`・`ai-router` (0.3.0)・`ai-chat` (0.1.0、`http://10.172.186.1:28210`) が全部 `up`。`/api/fs/config/ai-backends` の `chat_server` は `reach: up`・`token_name: rag-system-dev`・`skip_confirmation: true`・`models: 2`・`tools: 17`。

### 3. 確かめのために変えた dev の設定

| 何を | 前 | 後 | 理由 |
| --- | --- | --- | --- |
| `rag-system-dev` の `ai_tool_policy` (設定のデータベース) | `{"providers": {"builtin:code": false, "builtin:web": false}, "tools": {"http_request": true}}` | 空 (`{}`: 全部 on) | **`run_code` と `web_search` が、アプリの方針で切られていた** (古い形の頃の設定)。S4 の確かめを塞ぐ設定の誤りとして直した。確かめの間は、小さなモデルに呼ばせる道具を絞るために何度も書き換え、最後に空にした |
| `ai-chat-dev` の `[harness.sandbox] timeout_seconds` | 既定 (30 秒) | 既定に戻した | 短いトークンの期限をまたぐターンを作るために、一時 300 秒にした (`AI_CHAT_EXTRA_TOML`・`apply-config`)。終わってから消した |
| `rag-system-dev` の Vite の依存のキャッシュ (`frontend-cache/vite`) | 11-13 22:28 のもの | 消して作り直し | 不具合 3 が古いキャッシュのせいかを見るため (作り直しても同じだった) |

## 確かめた事実

小さなモデル (`dev-qwen3` = `qwen3:1.7b`) は、道具が多いと名指しても別の道具を呼ぶ。次の 2 つで呼ばせた。

- **道具を絞る**: `ai_tool_policy` で提供元を切り、要る道具だけを残す (S3 の G10 の仕組みそのもの。`{"providers": {"app:files": false, …}, "tools": {"read_file": true}}` の形も効いた)。
- **引数を書いて渡す**: 「`ask_user` を次の引数そのままで 1 回だけ呼んでください: {…}」。定義を省いた道具 (`run_code`・メディア) は、I2 と同じく「まず `tool_search` に聞く」と書く。

呼び方は、画面と同じ `POST /api/fs/ai/chat` (SSE)・`POST /api/fs/ai/operations/execute`・続きのターン (`operation_followup`) です。無認証の dev なので、利用者は `FS_NO_AUTH_UID` (1000) です。モデルの行は `dev-qwen3` を名指しました。

### (a) ファイルの道具

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| `list_files`・`read_file`・`search_rag`・`copy_to_chat` | 動く。ただし AI-Router の接続は読み取りを確かめるので、**全部カード** (`kind: host_tool`・`approval_key: host_read:router/dev-qwen3:app:<名前>`) になる。**結果の本文はモデルに届かない** (不具合 1) | 出来事 `tool_result` の `pending_operation`。フルアクセスの `operation_result.raw.files` には `/s4-check` の 5 行が入っていた (道具は正しく動いた) |
| `create_directory` | カード (`host:app:create_directory`) → 承認 → `/s4-check/made` ができた | `EXECUTE 200 {"action":"create_directory","created":["/s4-check/made"],"status":"executed"}` |
| `write_file` (新しいファイル) | カード (差分つき) → 承認 → `/s4-check/made/hello.txt` (18 バイト) | `{"action":"write_file","created":true,"status":"executed"}`。ダウンロードした中身が一致 |
| `write_file` (あるファイル) | `overwrite` が無いと断る | 「対象ファイルは既に存在します。全体を上書きする場合は overwrite=true を明示してください」 |
| `edit_file_replace` | 読んだ後はカード (差分つき) → 承認 → 本文が変わった | カードの `diff` と、ダウンロードした本文 |
| `move_file` | カード → 承認 → `/s4-check/sub/moveme.txt` へ。無いフォルダへの移動は断る (リネームしない) | `path not found: /s4-check/nonexistent` |
| `delete_file` | 読んだ後はカード → 承認で消える | 下の (b) |
| **read 強制** | 読んでいないファイルの編集・削除は、カードを作る前に断る | 「編集の前に read_file で /s4-check/moveme.txt を読んでください。読まずに編集提案はできません」・「削除 の前に read_file で …」 |
| **バックアップ** | 編集と削除の前に取られる | `/srv/rag-data/files/ai_backups/<uuid>/<時刻>.bak` と `index.jsonl`。削除の結果の `"backup":{"backed_up":1,"skipped":0}` |
| **承認待ちが SQLite に残り、再起動をまたぐ** | `ai_chat_pending_operations` に行があり、`rag-backend` を再起動しても残る。再起動の後に会話を読み直すとカードが出て、承認すると実行された | 行 (`owner_uid` 1000・`operation` に `turn_id`・`host.operation_ref` の `expected_sha256`)。再起動の後の `EXECUTE 200 {"action":"edit_file_replace","replacement_count":1,"status":"executed"}` |
| 別の利用者のファイルに届かない | **dev では確かめられない**。無認証の dev の利用者は管理者の扱いで、持ち主 uid 2000・mode 0600 にしたファイルを、ふつうの API (`GET /api/fs/files/{uuid}`) でも読めた。2 人目の利用者は作れない | 試験 (`copy_to_chat` の権限・`a_card_under_another_users_id_does_not_replace_it` ほか) に任せる |

### (b) 確認待ちのカード

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| 出る | 変える道具 6 つ (`create_directory`・`write_file`・`edit_file_replace`・`move_file`・`delete_file`・`save_chat_files`) で、アプリの `preview` のカード (要約・警告・差分) が出た | 出来事の `pending_operation.kind` が道具の名前 |
| 承認で実行 | 上の (a)。画面でも (下の (j)) | |
| 却下で実行されない | `delete_file` のカードを却下 → ファイルは残り、`ai_chat_pending_operations` の行は消えた | 一覧に `trash.txt` が残る・行の数 0 |
| 「常に許可」 | 画面が送る `auto_approve_kinds: ["host:app:delete_file"]` つきのターンで、カードにならずに動いた | `tool_result` の `auto_approved: "always"`・`backup.backed_up: 1`。ファイルは消えた |
| フルアクセス | `permission_mode: full` で、カードにならずに動いた | `auto_approved: "full_access"` |
| 鍵 | 読まない道具は `host:app:<名前>`、読む道具は `host_read:router/dev-qwen3:app:<名前>`。**`write_file` と `edit_file_replace` の鍵は `host_read:` の側** (差分で本文を見せる道具が `reads: true` を言うため。行ごとの許可になる) | カードの `approval_key` |

### (c) `ask_user`

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| 質問のカード | `kind: ask_user` のカードが出て、ターンは止まる | `pending_operation.arguments.questions[0]` = `{"header":"保存先","pick":"folder","question":"どのフォルダに保存しますか?"}` |
| `pick` の答えの検査 | 無い場所は「見つかりません」、フォルダの質問にファイルを答えると「フォルダではありません」で断り、カードは残る | 画面への誤りの文 |
| 答える | `/s4-check/made` を答えると続きのターンが動き、モデルは答えを受けて `present_files` を呼んだ | 記録の `operation_status: answered`・`question_answers: [{"path":"/s4-check/made"}]`。`presented_files` に `made` の行 (`id`・`uuid`・`place`) |

### (d) メディアの道具

`copy_to_chat` でフォルダのファイルを会話に渡してから呼んだ (フルアクセス)。

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| `media_transcript` (音声) | 動く。AI-Router の Whisper を通る | dev の読み上げで作った英語の WAV (5 秒) を置いて渡した。答え: `[00:00] Hello, this is a test recording for the chat server.` `[00:03] The password is orange.` (5.6 秒) |
| `media_transcript` (音声の無い動画) | 失敗する。文は「AI-Router でできませんでした (upstream_error)」だけ | ai-router-dev のログは `ffmpeg failed: Output file does not contain any stream` (画面の録画で、音声が無い)。理由がモデルにも利用者にも伝わらない (下の「気づいたこと」) |
| `video_frames` | フレームは作られ、会話のファイルになる (1024 px の JPEG、77,403 バイト)。**その直後にターンが誤りで終わる** (不具合 4) | `(エラー: AI-Router refused the step: HTTP 400 images_not_supported)`。`dev-qwen3` は画像を読めない行 |
| `ffmpeg_convert`・`image_upscale`・`separate_audio`・`view_image` | 見ていない | モデルが呼ばなかった (5 回頼んで、答えも呼び出しも無いまま終わる。I2 の「気づいたこと」の 2)。**ジョブのカードも見ていない** |

### (e) `run_code` の図

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| `copy_to_chat` (確認の道) | カード → 承認。モデルに `chat:file_…` が届いた | 続きのターンで、モデルが id をそのまま答えた |
| `run_code` (確認の道。**FX1**) | `input_files: ["chat:<id>"]` の `run_code` がカード (`kind: read_tool`・`read_tool:router/dev-qwen3:run_code`) → 承認 → 会話のファイルを読んで動き、図が会話のファイルになった | モデルが標準出力 `{'month': 'May', 'sales': '175'}` を答えた。`generated` に `chart.png` (`image/png`、13,294 バイト) |
| 図が正しい | 658×522 の PNG。5 本の棒 (Jan 120・Feb 150・Mar 90・Apr 210・May 175) で、元の CSV と合う | `GET /api/fs/ai/chat/attachments/{id}` (`Content-Type: image/png`・`nosniff`) を読んで見た |
| フルアクセス | `copy_to_chat` → `run_code` がカードにならずに動き、`chart_full.png` (11,859 バイト) | `渡したファイル: sales.csv (51 bytes)`・`stdout: 5` |
| 図をフォルダに保存 (道具 `save_chat_files`) | **通らない** (不具合 2)。カードは出るが、承認すると 400 | `EXECUTE 400 {"error":"bad_request","message":"files is required"}` |
| 図をフォルダに保存 (画面の「フォルダに保存」) | 通る。`/s4-check/made/chart.png` ができ、会話の図とバイトが同じ | `POST /api/fs/ai/chat/attachments/{id}/save` の答え (`path`・`place`・`size: 13294`・`uuid`) と `cmp` |

### (f) `web_search`

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| 何も読んでいない会話 | カードにならずに動く。ai-router-dev の検索を通る | `Top results (5 shown / 5 total)`・`engine=google cse, brave`。モデルは結果の URL を答えた |
| 読んだ後の会話 | カード (`kind: web_search`・`web_search:router/dev-qwen3`・「検索語を外部の検索エンジンへ送ります: …」) → 承認 → 続きのターンが答えた | 出来事 |

### (g) つなぎ直し

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| ブラウザを閉じて開き直す | ターンの途中で `POST /ai/chat` の流れを切り、`GET /ai/chat/sessions/{id}/stream` で入り直すと、**最初からの出来事が全部来て**、終わりまで続いた。保存された答えは 1 つ | 入り直した流れが 1,890 文字 (頭は「1, 2, 3…」、尻は「…399, 400」)・記録は `status: complete` の 1,890 文字 |
| backend とチャットサーバーの間が切れる | ターンの途中で `ai-chat-dev` の Caddy を再起動した。backend は新しい接続で続きを読み、**重複も欠けも無かった** | 番号つきの 47 行が 1 から 47 まで順に 1 つずつ。画面へ流れた本文と保存された本文が一致。backend の接続の口が替わった |
| `rag-backend` を再起動して続き | **続かない**。再起動の後、その会話の答えは `status: stopped` で本文は 0 文字、`stream` は 204。チャットサーバーの側のターンは止められず、モデルが終わるまで走った (約 1 分、GPU 95%) | 起動のログ `AI chat: marked interrupted turns as stopped swept=1`。下の不具合 5 |

### (h) 止める・短いトークン

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| ターンの途中で止める | `POST /ai/chat/stop` が 204 で、流れはすぐ終わり、答えは `status: stopped` で、それまでの本文が残る | 0.9 秒で止めて 125 文字。モデルが同じ文を繰り返して 280 秒続いていたターン (3 万字) も、止めるとすぐ終わり、GPU は 0% に戻った |
| 短いトークンの期限をまたぐターン | **続く。** 期限 (30 分) の 3 分前に始めたターンが、期限の 49 秒後にアプリの道具を呼び、backend は新しい短いトークンを作って答えを返し、ターンは終わりまで動いた | 下 |
| 置き換えた古いトークンを取り消さない (B1) | 古いトークンの行は `chat.db` に残り、そのトークンで始めたターンは止まらなかった | 下 |

期限をまたぐターンは、実際に待って見た (短い期限にする設定は無い: 期限は `services/chat_server/tokens.rs` の定数)。

- 08:48:39 に、`rag-backend` を起こし直した後の最初のターンで、利用者 1000 の短いトークンができた (期限は 09:18:39。`chat.db` の `session_tokens` の行)。
- 09:15:36 に、フルアクセスのターンを始めた。モデルは `tool_search` → `run_code` (`time.sleep(230)`。この間だけ ai-chat-dev の `run_code` の上限を 300 秒にした) → `create_directory` の順に呼ぶ。始めた時、トークンの残りは 3 分 3 秒で、作り直しの線 (残り 2 分) の前。
- 09:19:28 に `run_code` が終わり (`正常終了 (230253 ms)`・`stdout: 42`)、モデルが `create_directory` を呼んだ。**古いトークンの期限の 49 秒後**。backend は同じ秒に新しい短いトークンを作り (`session_tokens` の新しい行。前の行の 30 分 49 秒後)、道具の答えを返した。`/s4-check/after-expiry-3` ができ、ターンは終わった。
- `rag-backend` と `ai-chat` の journal に、警告も 401 も無い。期限の前の作り直し (残り 2 分) と、401 の後の作り直しのどちらが働いたかは、ログからは分からない (どちらも記録を出さない)。この並びでは、期限の後の最初の呼び出しがこの `host-results` なので、「期限が来たトークンを使う前に作り直す」側のはず。
- そのあと別の会話のターンを 1 つ流し、新しいトークンがそのまま使われた (行は増えない)。
- 見ていないもの: 走っているターンの横で、別のターンが作り直しを引き起こす形 (B1 のもう 1 つの形。試したが、台本の誤りで別のターンが後になった)。401 を受けてからの作り直し (時計がずれない限り、先に作り直しが働く)。

### (i) S3 のレビューの宿題

**M2 (チャットサーバーが作った `operation_ref` で変更を実行させられない)。** `rag-system-dev` の中で `unshare -mn --fork --pid --mount-proc` を作り、その中だけに一時のデータ (`/srv/rag-data` に空の置き場を bind)・一時の `fs` (HEAD の release。`127.0.0.1:3000`)・偽のチャットサーバー (Python。`capabilities` は本物の写し) を置いた。dev の `rag-backend` は止めていない。偽のサーバーは、1 つのターンの中で、自分で決めた `host_tool_call` を順に送る。

| 送ったもの | 答え | ファイル |
| --- | --- | --- |
| 読んでいないファイルの `delete_file` の `preview` | `failed` (read 強制) | 残る |
| 作り話の `operation_ref` つきの `delete_file` の `execute` | `failed`「この操作は、このターンが出した確認待ちの操作ではありません」 | 残る |
| `operation_ref` 無しの `delete_file` の `execute` | `failed` (read 強制。ふつうの呼び出しとして扱われ、カードを作る側の検査に当たる) | 残る |
| 作り話の `operation_ref` つきの `write_file` の `execute` | `failed` (同じ文) | できない |
| `read_file` (正しい読み取り) → `delete_file` の `preview` | `done` → `preview` (`operation_ref` つき) | |
| 本物の印に、別のファイルの引数 | `failed` | 残る |
| 本物の印を、別の道具 (`move_file`) で | `failed` | 残る |
| 本物の印・同じ引数 | `done` (`status: executed`・バックアップ 1) | 消える |
| 同じ `execute` をもう 1 度 | `failed` | |

終わった後の置き場は `victim2.txt` だけで、`ai_chat_pending_operations` は 0 行。1 件ずつ確認 (`ask`) とフルアクセスの両方で同じ。`fs` のログに `an execute named an operation this turn did not issue: it is not run` が 5 行。偽のサーバーが見た道は、アプリのトークンで `capabilities` と `session-tokens`、短いトークンで `turns` と `host-results` だけ。

S3 の記録のとおり、`preview` → `execute` をチャットサーバー自身が続けて送れば、利用者の承認なしに動く (カードにするかはチャットサーバーが決める)。守られているのは、`preview` の側の検査 (読んでいること・固定した中身) を飛ばせないことです。

**B1 (置き換えたトークンを取り消さない)** は上の (h)。走っているターンは、作り直しをまたいで終わりまで動いた。

**秘密の探索。** 値を出さずに、場所と数だけを数える台本で探した。探した語は、アプリのトークン 2 つ (`rag-system-dev`・`dev-check`) と ai-chat-dev に結び付けた AI-Router のトークンの値そのもの、`aic_…`・`aics_1.…`・`air_…`/`airs_…` の形、`Bearer <値>`。dev の URL に道の鍵は無い。

| 探した場所 | 結果 |
| --- | --- |
| 応答: `/ai/status`・`/ai/chat/capabilities`・`/system/services`・`/config/ai-backends`・`/system/version`・`/ai/chat/preferences`・`/jobs`・会話 38 個の全部とメッセージの詳細・この段で取ったターンの出来事 (SSE) の全部・画面の読み取りの結果 (127 ファイル) | 0 件 |
| `rag-system-dev` の journal (`rag-backend`・`rag-index-worker`・`rag-frontend-dev`・`caddy`、08:15 から) | 0 件 |
| `metadata.db` (全部の表の全部の値、20,711 個) | 0 件 |
| `system_config.db` | `settings.value` にだけ (`ai_chat_token` 1・`ai_router_*` 2)。置き場として正しい |
| 管理者の `GET /api/fs/config` | ある (設定を読む管理者の口。画面の欄は `type=password`) |
| `ai-chat-dev` の journal (`ai-chat`・`caddy`・`ai-chat-sandbox-broker`) | 0 件 |
| `ai-chat-dev` の `chat.db` | `tokens.router_token` にだけ (結び付けた AI-Router のトークン。`docs/setup.md` に書いてある置き方)。アプリのトークンと短いトークンの値は無い |
| M2 の一時の `fs` のログ | 0 件 |

### (j) 画面

headless Chrome の CDP で、模擬なしに dev の API を読んだ。**dev の画面 (`http://100.89.33.65:28080`、Vite) はチャットのタブが開かない** (不具合 3) ので、チャットの画面は、HEAD の画面の本番のビルド (S3 の子が 07:23 に作った `~/rag-s2-verify/apps/frontend-web/dist`。`src` は HEAD と同じ) を手元の口で配り、`/api` を dev へ中継して読んだ。会話は、この段で作った捨てるもの。

| 項目 | 結果 |
| --- | --- |
| チャットを開く | 会話の一覧 34 行・入力欄・ボタン (会話の一覧・できること・新しいチャット・ファイルを添付・声の録音・カメラ・モデル・音声会話)。コンソールの誤り 0 |
| 確認待ちのカード | 「実行確認が必要です」・要約・「送る引数」・ボタン「実行」「常に許可」「却下」 |
| 画面から送って、カードを押す | モデルを `dev-qwen3` に替え、フォルダの作成を頼む → カード → 「実行」→ `POST /ai/operations/execute` → 続きのターンが「フォルダ /s4-check/ui-made が作成されました」と答えた。フォルダができた。誤り 0 |
| ファイルのカード | `present_files` の行が「提示されたファイル (1)」と「エクスプローラーで開く」で出る |
| 質問のカード | 答えた後の形 (質問・見出し・答えた場所) で出る |
| 図 | `run_code` の図が会話の中に出る (`/api/fs/ai/chat/attachments/{id}`、読み込み済み・幅 658)。「拡大して表示: chart.png」「「chart.png」をフォルダに保存」のボタン。動画の場面も同じ |
| 「できること」 | モデル 2 つ・チャットサーバーの道具 16 個の説明 (`tool_search` のほか全部)・アプリの道具 18 個の名前・添付の説明。**方針で切ってある道具も並ぶ** (この読み取りの時、`ai_tool_policy` は提供元を全部切ってあった。S3b の残り) |
| 許可の切り替え | 入力欄に「許可を求める」(`aria-pressed=false`) がある |
| 設定の画面のチャットサーバーの節 | 説明・URL・平文の許可・トークンの欄 (`type=password`)・「つながっています http://10.172.186.1:28210 版 0.1.0 トークン: rag-system-dev モデル 2 個 組み込みツール 17 個」。AI-Router の節も出る (版 0.3.0・12 種の状態) |
| 横のはみ出し | 1440 px と 390 px (スマホの模擬) のどちらも 0 (チャット・会話・「できること」・設定) |
| 訳の無いキー | チャットの画面には無い (拾ったのは本文の URL とコードの断片だけ)。設定の画面の AI-Router の節に、訳の無い種類の名前 `search` が 1 つ (「search 使えます 1/1 が応答」。ほかの 11 種は日本語) |
| 画面から外へ | チャットサーバー (`:28210`)・AI-Router (`:28190`) への要求は 0。画面は `/api/fs/…` だけを叩く |
| ジョブのカード | 見ていない ((d) のとおり、ジョブを作る道具をモデルが呼ばなかった) |

## 見つけた不具合 (直していない)

再現の手順・証拠・原因は、調査の文書 [ai-chat-dev-s4-findings-2026-11-14.md](../research/done/ai-chat-dev-s4-findings-2026-11-14.md) に分けました。

| 番号 | 何が | 重さ | どちらの側 |
| --- | --- | --- | --- |
| 1 | 読むツール (`list_files`・`read_file`・`search_rag` ほか) の結果の本文が、モデルに届かない。AI-Router の接続の既定 (読み取りの確認) の下で、承認・「常に許可」・フルアクセスのどれでも | 重い | ai-chat (`approved_outcome`) と RAG-System の間 |
| 2 | `save_chat_files` のカードは実行できない (`files is required`) | 重い | RAG-System (`fs_host.rs` の `operation_of`) |
| 3 | dev の画面 (Vite) で、チャットのタブが開かない (`style-to-js` の読み込み)。S2 の反映から | 重い (dev だけ) | RAG-System (`vite.config.ts`) |
| 4 | 画像を読めない行で `video_frames` を呼ぶと、ターンが `images_not_supported` で終わる | 中 | ai-chat |
| 5 | `rag-backend` を再起動すると、走っていたターンの本文が消え (0 文字の `stopped`)、チャットサーバーの側は走り続ける | 中 | RAG-System |

軽いもの (dev の既定のモデルが答えない・`media_transcript` の失敗の理由・`run_code` の説明・設定の画面の `search`・小さなモデルの振る舞い・`write_file` の「常に許可」の鍵) も、同じ文書の「気づいたこと」にあります。

## S3b の残りが実機でどう見えるか

| S3 の記録の残り | 実機 | 利用者が困るか |
| --- | --- | --- |
| 設定の画面のチャットの既定のモデルは AI-Router のモデルから選ぶ | 節の文は「AI-Router の行か束を選びます」。dev は AI-Router の接続だけなので、名前は同じで効く | 外部 API の接続を足すまでは困らない |
| 画面の「フルアクセス」は、省けないときも出る | dev のトークンは `skip_confirmation` を持つので、省けない形は見ていない。切り替え (「許可を求める」) は出る | 省けないトークンでは、押しても 1 件ずつ確認になる (S3 の記録どおりのはず) |
| `tools.names` に、切った提供元の道具が残る | 「できること」に、方針で切った道具も全部並ぶ ((j)) | 「できる」と書いてあるのにモデルが使えない。dev は前の方針 (`run_code`・`web_search` を切る) のままでも、「コードを実行」「ウェブ検索」が並んでいたはず |
| chat-ui に「チャット未設定」の表示が無い | 見ていない (dev はつながっている) | — |
| `attachmentUrl` の先でチャットサーバーへ中継しない | 会話に取り込んだ後の図・フレームは出る。`copy_to_chat` の写しは画面に出ない (呼び出しの行だけ) | ターンの途中の図は、終わるまで出ない。短いターンでは気づかない |

困る順は、不具合 1 (読むツール)・不具合 3 (dev の画面)・不具合 2 (保存) の後です。

## dev の状態

- `rag-system-dev`: release `59f93018` (`dirty: false`)。`office`・`qdrant`・`ai-router`・`ai-chat` が `up`。`metadata.db` は新しい形 (会話はこの段で作った約 40 個。前の会話は `metadata.db.bak-s4-2026-11-14` の中)。`ai_tool_policy` は空。Vite の画面は、チャットのタブが開かない (不具合 3)。
- 置き場に残したもの: フォルダ `/s4-check` (CSV・メモ・図・英語の WAV・空のフォルダ 7 つ。約 300 KB)。消してよい。持ち主を uid 2000 にした `other-secret.txt` は消した。
- `ai-chat-dev`: ai-chat `0083401`。設定は I2 のまま (`timeout_seconds` は戻した)。トークンは `admin`・`dev-check`・`rag-system-dev` (I2 のもの)。
- `ai-router-dev`: 触れていない (モデルの応答・検索・Whisper・読み上げを使っただけ)。
- 残したファイル: コンテナの `/root/dbcopy-s4/copy_rows.py` (行を写す台本)。`~/ai-chat-dev-2026-11-14-clean` は `0083401` になった。
- 消したもの: M2 の一時の置き場 (`/root/m2`)・手元の口 (`127.0.0.1:28877`)・scratchpad のトークンの写し。
- 資源: ホストの available は 8.7〜16 GB (他の人の llama-server が 9 GB)。OOM は無い (`rag-system-dev`・`ai-chat-dev` の `memory.events` の `oom`・`oom_kill` は 0)。

## 見ていないもの

- 2 人目の利用者 (無認証の dev では作れない)。
- `ffmpeg_convert`・`image_upscale`・`separate_audio`・`view_image`・yt-dlp の道具と、ジョブのカード。
- 省けないトークンでの「フルアクセス」・チャット未設定の画面。
- e2e の台本 (`checks.mjs`・`screens.mjs`)。
- 枠が 1 の行に 2 人が同時に送る順番 (方針の検証の節の R1)。

## 次の段へ

1. 不具合 1〜5 を直す (1 は ai-chat、2・3・5 は RAG-System、4 は ai-chat)。1 と 3 が入るまで、dev のチャットは利用者が試せる形になっていない。直す場所の見当:
   - 1: ai-chat の `approved_outcome` が、`data` があっても `content` を `context` として残す。取り決めの「`data` は、承認したカードの `execute` では、何をしたかを言う欄」は、アプリが `preview` を出したカードの話で、チャットサーバーが作った読み取りのカードには当たらない。RAG-System の側では、読むツールが、自分の呼び出しがカードの道かを知る手段が無い。
   - 2: `execute` の操作の引数を、`preview` が作ったものにする (カードの記録が持っている)。
   - 3: `vite.config.ts` の `optimizeDeps.include` に、`@sskrc/ui-kit` の原本が読む CommonJS の依存を足す (試していない)。
   - 5: 起動の時に、止めた印を付けたターンの利用者の短いトークンを取り消す (アプリのトークンでできる) か、ターンの id を残して止める。
2. 直した後に、もう一度見るもの: 読むツールの本文がモデルに届くこと (承認・「常に許可」・フルアクセス)・`save_chat_files` のカード・dev の Vite の画面・ジョブのカード。
3. dev の既定のモデルを答える行にする (ai-router-dev に `gemma4:e4b` を取り込むか、既定を替える。ai-router-dev の変更なので、この段ではしていない)。
4. S3 の「次の段へ」の A1・V1 は、そのまま残っている。

## かかった時間

08:15 から 09:25 まで、約 70 分。作り直し (ai-chat-dev 1 分 12 秒・RAG-System のビルド 2 分 20 秒・DB 1 分) は 10 分、道具とカードの確かめが 25 分、つなぎ直し・M2・秘密の探索・画面が 20 分、期限をまたぐターンの待ちが 30 分 (ほかの確かめと並べた)。
