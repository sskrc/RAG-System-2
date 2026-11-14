# dev の実機で、S4 の不具合の直し (FX2・FX3) が効いていることを確かめた (S4b、2026-11-14)

前の段は [ai-chat-dev-s4-2026-11-14.md](ai-chat-dev-s4-2026-11-14.md) (見つけた 5 つの不具合)、直しは RAG-System の [ai-chat-s4-fixes-2026-11-14.md](ai-chat-s4-fixes-2026-11-14.md) (FX3: 不具合 2・3・5) と ai-chat の `chat-product-split-fx2-2026-11-14.md` (FX2: 不具合 1・4) です。調査は [ai-chat-dev-s4-findings-2026-11-14.md](../research/done/ai-chat-dev-s4-findings-2026-11-14.md)。

この段はコードを変えていません。`ai-chat-dev` と `rag-system-dev` を HEAD から作り直し、本物のモデル (`dev-qwen3` = `qwen3:1.7b`) とデータで、直した 5 つが直っていることを見ました。**5 つとも直っていました。** 新しく見つけた不具合は軽いもの 2 つ (下の「見つけたこと」) です。秘密 (トークン・鍵) は、この文書にもコミットにも書いていません。方針の S4 の ✅ は付けていません (親が付ける)。

## 先に結論

| 前の S4 の不具合 | 結果 |
| --- | --- |
| 1 読むツールの結果の本文がモデルに届かない | 直った。承認・「常に許可」・フルアクセスのどれでも、モデルが実際のファイル名・内容で答えた。同じカードは繰り返し出なかった (空のフォルダだけ例外。「見つけたこと」の 1) |
| 2 `save_chat_files` のカードが `400 files is required` | 直った。承認で `/s4-check/made/chart_1.png` ができ、画像として正しい (会話の図とバイトが同じ) |
| 3 dev の Vite でチャットのタブが開かない | 直った。`/chat` の入力欄が出て、コンソールの誤り 0。`/`・`/settings` も 0 |
| 4 画像を読めない行で `video_frames` がターンを終わらせる | 直った。フレームは会話のファイルになり、ターンは答えまで続いた |
| 5 `rag-backend` の再起動でターンが止まらない | 直った。答えは「サーバーが再起動したため、このターンは中断されました」で `stopped`。チャットサーバーの側も、停止の直後に止まった |

前の S4 で通ったもの (ファイルを変える道具・確認のカード・`ask_user`・`copy_to_chat` → `run_code` → 図・`web_search`・つなぎ直し・止める) は壊れていません。秘密は、設定を読む管理者の口と設定 DB・`chat.db` の結び付け以外のどこにも出ませんでした。

## やったこと

### 1. `ai-chat-dev` を ai-chat の HEAD (`1a67852`) から作り直した

- ソース: I2 の置き場 `~/ai-chat-dev-2026-11-14-clean` (LXD の `dev-source` の元) の追跡ファイルを消し、`~/Desktop/ai-chat` (`git pull` は up to date) の `1a67852` の `git archive` を展開して 1 つのコミットにした。`git ls-tree -r` が `1a67852` と一致 (725 ファイル)。設定・秘密のファイル・`vendor/`・`.assets-cache/` は前のまま。マウントは同じ場所を指すので付け替えは要らなかった。
- `./ai-chat-setup.sh --dev` (flock と `systemd-run --user --scope -p MemoryMax=7G -p MemorySwapMax=0` で包んだ) を流し直した: 1 分 18 秒。コンテナは作り直していない。
- 確かめ: `ai-chat`・`caddy`・`ai-chat-loopback-guard`・`ai-chat-sandbox-broker.socket`・`docker` が active、`systemctl --failed` は空、`ai_chat` の実行ファイルは 12:19 のもの、`/healthz` 200。`chat.db` の形は変わらず、トークン (`admin`・`dev-check`・`rag-system-dev`) は残った。

### 2. `rag-system-dev` を RAG-System の HEAD (`607614c9`) から、clean-src で作り直した

- ビルド: 作業ツリーに他の人の書きかけ (F0 の `scripts/fm-audio/` ほか) があるので、HEAD の `git archive` (`apps/backend-rs`・`deploy`・`setup/constants.json`・`scripts/build-info.sh`) とホストの `vendor/` の `ai-router-crates`・`ai-chat-crates` を、コンテナの `/var/lib/rag-system/dev/clean-src` に展開した。利用者 `rag-dev-build` で `cargo build --release --locked --workspace --bins` を `RAG_BUILD_COMMIT`・`RAG_BUILD_COMMITTED_AT`・`RAG_BUILD_DIRTY=0` を渡して流した (出力は今までと同じ `/var/lib/rag-system/dev/backend-target`)。2 分 25 秒。
- **DB の作り直し** (FX3 で `ai_chat_running_turns` が増えたため): `rag-backend` と `rag-index-worker` を止め、`metadata.db` を `sqlite3.backup` で `metadata.db.bak-s4b-2026-11-14` (0600) に撮り、前の S4 の `/root/dbcopy-s4/copy_rows.py` (使い捨て。リポジトリには入れていない) で新しい `metadata.sql` へ行を写した。先に写しで試し、本番を置き換えた。会話の表 (`ai_chat_*` の 6 つ) は写さず (48 会話・141 メッセージ・5 カードが消えた)、新しい表 `ai_chat_running_turns` ができた。ほかの表は全部の行を写した (`inodes` 143 行)。`foreign_key_check` は空、`integrity_check` は ok、trigger 32 本。
- 設定の 3 か所 (`rag-dev.toml`・`/etc/rag-system/backend.env`・設定 DB の `ai_chat_token`) は触っていない。値の sha256 の頭 8 文字が 3 か所で同じ。`ai_chat_url` と `ai_chat_allow_plaintext` も前のまま。
- 再起動: `rag-backend`・`rag-index-worker`・`rag-frontend-dev`。**Vite の設定の反映**: dev の `/opt/rag-system` はホストの作業ツリーの bind mount なので、`apps/frontend-web/vite.config.ts` (HEAD の変更) は元から見えている。最適化のキャッシュ (`apps/frontend-web/node_modules/.vite` と `frontend-cache/vite`) を消して `rag-frontend-dev` を再起動した (Vite 7.3.1 が 325 ms で起動、依存を新しく束ねた)。
- 確かめ: `GET /api/fs/system/version` は `commit: 607614c93263f9d0f96400939aa9b11258a6882c`・`dirty: false`。画面のサイドバーも `v0.1.0 · 607614c · 11/14 12:16`。`/api/fs/system/services` は `office`・`qdrant`・`ai-router` (0.3.0)・`ai-chat` (0.1.0) が全部 `up`。`/api/fs/config/ai-backends` の `chat_server` は `reach: up`・`token_name: rag-system-dev`・`skip_confirmation: true`・`models: 2`。

**手違い (直した)**: 版を見ようとして、`fs` のコピーを引数 `--version` で起こしてしまい、これは本物のサーバーとして起動した (最初の設定の画面の待ち受けに入った)。すぐ止め、作った `/root/.local/share/rag-system` (空の一時のデータ) とコピーを消した。dev の `/srv/rag-data` には書いていない (`metadata.db` は前の手順のまま)。

### 3. 確かめのために変えた dev の設定

| 何を | 変えたこと |
| --- | --- |
| `ai_tool_policy` (設定 DB) | 一度 `builtin:code`・`web`・`generate`・`media` を切り、`ask_user` を呼ばせてから、空 (`{"providers": {}, "tools": {}}`) に戻した。最後は空 |
| 置き場 | `/s4-check/made/chart_1.png` (図の保存)・空のフォルダ `/s4-check/s4b-made` ができた。`/s4-check/s4b-made/hello.txt` は作って・書き換えて・消した。消してよい |
| 会話 | 確かめのために作った会話が約 30 個 (題が `s4b-…`)。消してよい |

## 確かめた事実

呼び方は前の S4 と同じです。画面と同じ `POST /api/fs/ai/chat` (SSE)・`POST /api/fs/ai/operations/execute`・続きのターン (`operation_followup`)。無認証の dev なので、利用者は `FS_NO_AUTH_UID` (1000)。モデルの行は `dev-qwen3`。小さなモデルは道具を自分から呼ばないことが多いので、引数を書いて渡し、省いた道具 (`run_code`・`video_frames`・`ask_user`) は先に `tool_search` を呼ばせました。道具を呼ばず答えもしないターンは、同じ頼み方でやり直しました (その回は数に入れていません)。使い捨ての台本はホストの scratchpad に置き、リポジトリには入れていません。

### (a) 不具合 1: 読むツールの結果の本文がモデルに届く

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| `list_files` (1 件ずつ確認) | カード `host_read:router/dev-qwen3:app:list_files` が 1 枚。承認すると、モデルは `/s4-check` の実際の名前 (`memo.txt`・`sales.csv`・`speech.wav` と、フォルダ) を答えた。無い名前は無い。承認の後に同じカードは出なかった | 実際の一覧 (`/api/fs/metadata/1605/children`) と一致。モデルの思考に、フォルダ名 (`after-expiry-1`・`dry1`…) まで出ていた |
| `read_file` (1 件ずつ確認) | カード 1 枚。承認の後、モデルの思考に `S4 のメモです。` と「答えてくださいは「みかん」です」が出た (本文が届いた)。カードの繰り返しは無い | 続きのターンの `thinking` |
| 「常に許可」 (`auto_approve_kinds: ["host_read:router/dev-qwen3:app:read_file"]`) | カードにならずに動き、結果の本文 (`read_file: /s4-check/memo.txt` と 3 行) が `tool_result` に入った。「2 行目の果物は?」に「みかん」 | `tool_result.content` |
| フルアクセス (`permission_mode: full`) の `list_files` | カードにならず、結果の本文 (`list_files: /s4-check` と各行) が `tool_result` に入り、モデルが名前を答えた | 同上 |
| `search_rag` (フルアクセス) | 結果の本文 (出典・保存先・関連度・本文) がモデルに届き、モデルは `/s4-check/memo.txt` と、もう 1 件の動画の文字起こしを、保存先つきで答えた | `tool_result.content` と答え |
| カードの繰り返し | 中身のあるフォルダ (`/s4-check/made`) の `list_files` は 1 枚で終わり、`chart.png`・`chart_1.png`・`hello.txt` を答えた。**空のフォルダは例外** (「見つけたこと」の 1) | 承認回数 |

### (b) 不具合 2: `save_chat_files` のカード

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| 会話のファイルを作る | `copy_to_chat` (`/s4-check/sales.csv`) → `run_code` (`input_files: ["chat:<id>"]`、pandas と matplotlib) で `chart.png` (会話のファイル、13,294 バイト) ができた | `generated` に `chart.png` (`image/png`) |
| カード | `save_chat_files` (引数 `{"ids":[<図の id>],"parent_path":"/s4-check/made"}`) がカード (`kind: save_chat_files`、`approval_key: host:app:save_chat_files`、要約「/s4-check/made に 1 件保存します: chart.png」、`create_plan` に id と名前とフォルダ) | `pending_operation` |
| 承認 | `400 files is required` にならない。`EXECUTE 200 {"action":"save_chat_files","status":"ok","uploaded":[{"name":"chart_1.png","path":"/s4-check/made/chart_1.png","size":13294,…}],"uploaded_count":1}`。同じ名前があったので番号つきの名前になった (「同じ名前があれば番号を付ける」のとおり)。続きのターンもモデルが「保存されました」と答えた | 答え |
| 保存した図 | フォルダに現れた。`GET /api/fs/files/<uuid>` は `200 image/png` 13,294 バイト、658×522 の PNG。会話の図とバイトが同じ (`cmp`)。見ると 5 本の棒 (Jan 120・Feb 150・Mar 90・Apr 210・May 175) |  |

### (c) 不具合 3: dev の Vite でチャットのタブが開く

headless Chrome (`google-chrome --headless=new`、一時のユーザーデータ。CDP で WebSocket を止め、`/api/*` のうち GET と、画面が読み取りのために使う POST 2 つ (`/photos/search`・会話の作成) だけを通した) で `http://100.89.33.65:28080` を開いた。会話の作成で空の会話が 1 つできたので、消した。

| 画面 | 結果 |
| --- | --- |
| `/chat` | 入力欄「何でもどうぞ」が出る。会話の一覧・「できること」・「新しいチャット」・モデルの選択・「許可を求める」・声のボタン。コンソールの誤り 0・`ErrorBoundary` 無し |
| `/` | 一覧が出る。誤り 0 |
| `/settings` | 開く。誤り 0 |
| `/photos` | 開く (メディア 35 件・人物 9 人・類似グループ 3 件)。コンソールの JS の誤りは 0。**ネットワークの 404 が 1 件**: 65 MB の動画 (`REC_20260422_120007.mp4`) の `thumbnail` (`GET /api/fs/files/<uuid>/thumbnail`)。サムネイルの調整の巡回が「2 件試して 0 件作れた」と言っている動画のもの。チャットとも Vite とも無関係で、この段の作り直しの前から (調べていない) |

横のはみ出しは 1440 px で 0。

### (d) 不具合 5: `rag-backend` の再起動でターンが止まる

台本で `run_code` (`time.sleep(24)`) を呼ばせ、`tool_start` が出た 5 秒後に `systemctl restart rag-backend` した (12:38:01)。

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| 答え | `status: stopped`・本文は「(エラー: サーバーが再起動したため、このターンは中断されました。もう一度送ってください)」。`GET …/stream` は 204 | 会話 |
| backend | `AI chat: marked interrupted turns as stopped swept=1` (12:38:02.02)・`AI chat: stopped a turn a restart cut off turn_id=… uid=1000 stopped=true` (12:38:02.13)。`ai_chat_running_turns` は 0 行 | `rag-backend` の journal・DB |
| チャットサーバーの側 | **止まった。** `run_code` の入れ物 (`ai-chat-code-…`) は 12:37:56 に始まり、12:38:02.6 に `ai_chat_sandbox_broker: a run was stopped: its client went away` で止まった (24 秒の `sleep` が 5 秒で)。その後、モデルへの要求も入れ物も無い | `ai-chat-dev` の journal (`ai-chat` は info で何も出さないので、broker の行で見た) |

前の S4 は、止まらずにモデルが終わるまで走っていた (約 1 分・GPU 95%)。最初の 2 回の試し (モデルが `run_code` を呼ばない回) は、再起動の前にターンが終わっていた (`complete`) ので数に入れていない。

### (e) 画像を読めない行の `video_frames` (前の S4 の不具合 4)

`copy_to_chat` で `/Screenrecorder-20261025-092009_1.mp4` (14 MB の画面の録画) を会話に渡し、`video_frames` (`{"target":"chat:<id>","times":[1,2]}`) を呼ばせた (`dev-qwen3` は `images: false`)。

- 結果: `切り出したフレーム: - 1.0 秒 (77403 bytes) chat:file_… - 2.0 秒 (83378 bytes) chat:file_… このツールが見せようとした画像 2 件は、このモデルが画像を読めないので渡していません。画像は見ずに続けてください (ファイルがあれば会話に置かれています)。`
- **ターンは終わらずに続いた**: モデルが答え (`status: complete`) を返した。`images_not_supported` の誤りは無い。フレーム 2 枚 (`frame-1.0s.jpg`・`frame-2.0s.jpg`、JPEG) は会話のファイルになった。

### (f) 前の S4 で通ったもの

| 項目 | 結果 | 証拠 |
| --- | --- | --- |
| `create_directory` | カード → 承認 → `/s4-check/s4b-made` ができた | 一覧 |
| `write_file` | カード → 承認 → `hello.txt` が `hello s4b` で届いた | ダウンロードした中身 |
| `read_file` → `edit_file_replace` | カード (読んだ後) → 承認 → 本文が `goodbye s4b` に | 中身 |
| `delete_file` の却下 | カードを却下 → ファイルは残る | 一覧 |
| `delete_file` の承認 | 読んだ後のカード → 承認 → 消えた。`backup: {backed_up: 1, skipped: 0}` | 一覧・結果 |
| `ask_user` (`pick: folder`) | 種別 `ask_user` のカード (見出し「保存先」・質問・`pick`) が出て、答え (`/s4-check/made`) の続きのターンが動いた | カードと続きのターン |
| `copy_to_chat` → `run_code` → 図 | 上の (b)。PNG が正しい | |
| `web_search` | カードにならずに動き、ai-router-dev の検索の結果 (候補・インフォボックス・結果) が届き、モデルが最初の結果の題を答えた | `tool_result` |
| つなぎ直し | ターンの途中 (`run_code` の `tool_start`、602 個目の出来事) で `POST /ai/chat` の流れを切り、`GET /ai/chat/sessions/{id}/stream` で入り直すと、最初 (`session`・`context`・`thinking`) から 1,131 個の出来事が来て `done` で終わった。保存された答えは 1 つ | |
| 止める | `POST /ai/chat/stop` (`{"session_id", "operation_id": ""}`) が 204。`run_code` の 4 秒後に止めると、流れは 0.0 秒で終わり、答えは `stopped` | |

(`POST /ai/chat/stop` は `session_id` と `operation_id` の両方が要る。`{}` だと 404。)

### (g) 秘密の探索

値を出さず、場所と数だけを数えた。探した語は、アプリのトークン (`rag-system-dev`)・RAG-System の AI-Router のトークン 2 つ・`ai-chat-dev` に結び付けた AI-Router のトークン (どちらも、設定 DB と `chat.db` から台本の中で読み、探すだけに使った)、`aic_…`・`aics_1.…`・`air_`/`airs_`・`Bearer <値>` の形。もう 1 つのアプリのトークン (`dev-check`) の値は取っていない (形では探した)。

| 探した場所 | 結果 |
| --- | --- |
| 応答: `/ai/status`・`/ai/chat/capabilities`・`/system/services`・`/config/ai-backends`・`/system/version`・`/ai/chat/preferences`・`/jobs`・`/ai/chat/sessions`・会話 30 個の全部 (メッセージ・`tool_trace`・添付) | 0 件 |
| この段で取ったターンの出来事 (SSE) 2 ターンと承認の答え (101 KB) | 0 件 |
| `rag-system-dev` の journal (12:15 から 384 行。`rag-backend`・`caddy`・`rag-index-worker`・`rag-frontend-dev` ほか) | 0 件 |
| `metadata.db` (全部の表の全部の値、7,737 行) | 0 件 |
| `system_config.db` | `settings.value` にだけ (トークンの設定の行)。置き場として正しい |
| 管理者の `GET /api/fs/config` | ある (設定を読む管理者の口) |
| `ai-chat-dev` の journal (12:15 から 186 行) | 0 件 |
| `ai-chat-dev` の `chat.db` (63 行) | `tokens.router_token` にだけ (結び付けた AI-Router のトークン) |

## 見つけたこと

どちらも軽く、この段では直していません。

1. **空のフォルダの `list_files` の結果は見出しの 1 行だけで、「空」と言わない。** `fs_host.rs` の `FileTool::ListFiles` が `list_files: <target>` と各行しか返さない。小さなモデルが「まだ実行中」と読み、1 件ずつ確認の道で同じ `list_files` のカードを 2〜5 枚出した (中身のあるフォルダは 1 枚で終わる。フルアクセスは 1 回で答えた)。**再現**: ask モードで、空のフォルダ (`/s4-check/s4b-made`) について `list_files` を呼ばせ、カードを承認し続ける。直す見当: 空のとき「(空のフォルダ)」の 1 行を足す。FX2 の直しの失敗ではなく、結果が空のときに文が足りない別の話。
2. **`run_code` の説明に、置き場のパスの話が残っている。** `read_file` を会話のファイル (`chat:<id>`) に向けると「見つかりません」になり、モデルが迷う (台本の最初の試しで、モデルが `/s4-check/sales.csv` を `input_files` に渡して失敗した)。前の調査の「ai-chat の側に送るもの」のとおり (ai-chat の `harness/src/schema.rs`)。この段で新しく分かったことは無く、直ったとは言えない。

そのほかの観察 (直す対象ではない):

- `qwen3:1.7b` は、道具を自分から呼ばない・数の指定を無視して別の道具を呼ぶ・答えが短く切れる (`read_file` の結果の 3 行のうち 1 行しか引用しない回があった)。思考の側には全部の本文が出ているので、届いていないのではなくモデルの癖。
- 12:41 に `ai-router-dev` の `dev-qwen3` が一時 `model_down` (HTTP 503) になり、`ask_user` の台本が 2 回 (3 回ずつ) 始まらなかった。数分で戻った (ai-router-dev は読むだけで、触れていない)。
- 画像の索引 (`caption`) が `chart_1.png` で `AI-Router answered HTTP 502 (upstream_error)` になった (`dev` の既定のモデルの行が答えない。前の S4 の「気づいたこと」のとおり)。

## dev の状態

- `rag-system-dev`: release `607614c9` (`dirty: false`)。`rag-backend`・`rag-frontend-dev`・`rag-index-worker` が active。`office`・`qdrant`・`ai-router`・`ai-chat` が `up`。`metadata.db` は新しい形 (会話はこの段で作った約 30 個)。バックアップ `metadata.db.bak-s4b-2026-11-14` (前の `bak-s4-2026-11-14` と古いものも残っている)。`ai_tool_policy` は空。Vite の画面は `/chat` が開く。
- コンテナに残したもの: `/var/lib/rag-system/dev/clean-src` (HEAD の材料、11 MB)・`/root/dbcopy-s4/copy_rows.py`・空の `/root/.local`。
- 置き場に残したもの: `/s4-check` (前の S4 のもの) と、この段の `/s4-check/s4b-made` (空)・`/s4-check/made/chart_1.png`。消してよい。
- `ai-chat-dev`: ai-chat `1a67852` (`~/ai-chat-dev-2026-11-14-clean`)。設定は前のまま。トークンは `admin`・`dev-check`・`rag-system-dev`。
- `ai-router-dev`: 触れていない (モデルの応答・検索を使っただけ)。
- 資源: ホストの available は 4.8〜13 GB (他の人の llama-server と ollama)。OOM は無い。

## 見ていないもの

- ジョブのカード (`ffmpeg_convert`・`image_upscale`・`separate_audio`・yt-dlp の道具)。この段の頼みの範囲外。
- 2 人目の利用者 (無認証の dev では作れない)・省けないトークンでの「フルアクセス」・チャット未設定の画面。
- 画面 (ブラウザ) から押す承認と「常に許可」 (API の同じ道は通した)。
- 画像を読める行での `video_frames` (dev に画像を読める行が無い)。
- 前の S4 の「走っているターンの横で別のターンが作り直しを引き起こす」形。
- `rag-backend` の再起動の後、チャットサーバーが 12 回の再試行を使い切る形 (つながらない間の再起動)。

## 次の段へ

1. 不具合 1〜5 は直った。方針の S4 の ✅ は親が付ける。
2. 空のフォルダの `list_files` に「空」の一文を足す (RAG-System、軽い)。`run_code` の説明は ai-chat。
3. dev の既定のモデルの行 (`6600b5867acd`) が答えない件は、前の S4 のとおり残っている。

## かかった時間

12:10 から 12:50 まで、約 40 分。作り直し (`ai-chat-dev` 1 分 18 秒・RAG-System のビルド 2 分 25 秒・DB 1 分) が 10 分、確かめの台本づくりと実行が 30 分 (再起動をまたぐターンの試し・空のフォルダの調べを含む)。
