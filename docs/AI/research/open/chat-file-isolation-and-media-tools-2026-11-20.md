# チャットのファイルの権限の単位と、yt-dlp / ffmpeg の呼び出し箇所 (2026-11-20)

調査だけ。直し方は書かない。コードは変えていない。
報告のきっかけ: 「チャットに渡したファイルが、ほかのチャットからも閲覧できてしまう」。
方針の前提: チャット本体は近く ai-chat から RAG-System に戻る。yt-dlp と ffmpeg の実行は RAG-System に移す。

対象のリポジトリ (略称): RAG = `~/Desktop/RAG-System-2/apps/backend-rs`、CHAT = `~/Desktop/ai-chat/apps/backend-rs`、ROUTER = `~/Desktop/ai-router/apps/backend-rs`。
いずれも HEAD の作業ツリーを読んだ (ai-chat v0.5.0 を RAG が取り込んだ状態)。

## 1. 結論

チャットのファイルには、置き場が 2 つある。権限を見る単位が違う。

| 置き場 | 単位 | 会話は見ているか |
| --- | --- | --- |
| RAG の会話の添付 (`ai_chat_attachments` と pool の `ai-chat-attachments/<session>/<id>`) | 利用者 (uid)。一部の道具の入口だけ会話も見る | 道具の入口 (`resolve_chat_file`) だけ。HTTP の取得口は見ない |
| ai-chat のファイル置き場 (`files` 表。`POST /v1/files` と turn の道具の成果物) | 持ち主 = 短いトークン = RAG の 1 利用者 (`holder_of(token_id, end_user)`) | **見ていない**。会話という欄がそもそも無い |

RAG は利用者 1 人を、ai-chat の end user 1 人に 1 対 1 で対応させている (`ai_chat/chat_line.rs:17` `end_user_of(uid) = uid.to_string()`)。
したがって ai-chat 側の置き場は、**同じ利用者の全部の会話で 1 つ**である。会話を分けて守る仕組みは、ai-chat 側にはない。
別の利用者のファイルが読める経路は、コードからは見つからなかった (3 章)。ただし無認証の配備は例外 (2.7)。

## 2. 経路ごとの、権限を見る単位

### 2.1 ai-chat の files API (`CHAT/server/src/file_api.rs`)

- `holder()` (`file_api.rs:70`) が `Holder::of(token, X-AI-End-User)` を作る。`Holder.key` は `holder_of(token.id, end_user)` (`server/src/tokens.rs:84`、`server/src/files.rs:66-103`)。
- `list` (226)・`show` (237)・`content` (288)・`delete` (332) は、どれも `holder.key` と id の一致だけを見る。`files.get(&holder.key, id)` (`files.rs:854` `get_now` は `WHERE id=? AND owner=? AND expires_at>?`)。
- 短いトークンの end user は固定で、別の名前を言うと `end_user_mismatch` (`tokens.rs:176`)。**利用者の壁は有効**。会話の欄は表に無い (`files.rs:1-60` の設計文でも「The chat keeps no conversation」)。
- 結果: 同じ利用者のどの会話の `file_...` も、id さえ分かれば list / content / delete が通る。

### 2.2 ターン API の `input.files` (`CHAT/server/src/turns/run.rs:115-122`)

`state.files.get(&holder.key, bare_id(file_id))` だけ。会話 (RAG の session) は引数にない。RAG が渡さないので、ターンに会話の印も付かない。

### 2.3 ai-chat の道具が読む経路 (`CHAT/server/src/turns/ports.rs` の `TurnFiles`)

- `TurnFiles::find` (`ports.rs:363`) は、持ち主のどのファイルでも `(self.session, row)` を返す。`self.session` は**このターンの id** (`ports.rs:180`、`run.rs:180`)。
- harness の入口 `resolve_chat_file` (`CHAT/host-contract/src/chat_files.rs:175-199`) は「別の会話のファイルは、同じ利用者のものでも断る」と文書に書いている。しかし ai-chat 側の `ChatFiles` 実装は、返す会話を常に今のターンの id にするので、`session != Some(owner_session)` の検査 (`chat_files.rs:194`) は**この実装では必ず通る**。会話の分離は、RAG 側の実装 (2.5) でだけ効き、ai-chat 側の実装では効かない。
- `TurnFiles::input` (`ports.rs:238`) は `get_now(holder.key, id)`。ffmpeg_convert・video_frames・view_image・media_transcript などの `target` (`media.rs:606` `input_of`) も同じ。run_code の `input_files` の `chat:<id>` は `chat_lookup::resolve` (`harness/src/run_code.rs:66`) から同じ `find` へ。
- `earlier_note` (`ports.rs:257`、呼び元 `run.rs:364`) は、**毎ターン**、持ち主の最新 20 件 (`EARLIER_FILES`、`ports.rs:157`) の名前・種類・大きさ・`chat:<id>` を、モデルに「利用者が前に置いたファイル、または前のターンで作ったファイル」として渡す。別の会話のファイルが、新しい会話のモデルに id 付きで見える。
- `candidates` (`ports.rs:274`、`media.rs:613`) も、道具が「ファイルが見つからない」と答えるときに、持ち主の最新のファイルを 5 件、id 付きで返す。同じく会話をまたぐ。

### 2.4 run_code の作業ディレクトリ

`CHAT/sandbox-broker/src/workspace.rs`: 1 回の実行ごとの tmpfs で、実行が終われば消える。実行をまたいで残らず、会話・利用者の間で共有されない。入力は読み込んだ写し (`harness/src/code_sandbox.rs:21`)。run_code の出力のファイルは `TurnFiles::keep` (`ports.rs`) で持ち主のファイルとして ai-chat の置き場に入る (= 2.1 と同じ単位)。

### 2.5 RAG の会話の添付 (`RAG/ai_chat/*`、`RAG/stores/ai_chat_store.rs`)

- 利用者が付けた画像と、ai-chat の道具が作ったファイル (`bring_in`、`ai_chat/chat_turn_files.rs`) は、RAG の `ai_chat_attachments` に行を持ち、実体は `<pool>/ai-chat-attachments/<session>/<id>`。
- `PoolChatFiles::find_in(uid, session, id)` (`ai_chat/server_ports.rs:56`) → `find_attachment` (`stores/ai_chat_store.rs:1593`) は `s.owner_uid = ?2` で利用者を絞る。**会話は `ORDER BY (m.session_id = ?3) DESC` の好みでしかなく、条件ではない**。別の会話の行も返る。
- 会話を絞るのは呼び手の `resolve_chat_file` (`chat_files.rs:194`、RAG の実装では `owner_session` が本物)。RAG の `resolve` (`ai_chat/chat_files.rs:20`) の試験 (`chat_files.rs:310`) は、別の利用者・別の会話・会話なしを断ることを確かめている。**RAG の道具の入口では、会話の壁が効いている**。
- 例外: 同じ入口の `staged` の枝 (`chat_files.rs:183`)。まだ会話に付いていない録音 (`ai-chat-uploads/<uid>/<id>`) は uid だけで見つかる。これは設計どおり (次のメッセージが運ぶ録音)。
- `save_to_folder` / `save_into` (`ai_chat/chat_files.rs:199,237`) は `state.chat_files.find(uid, id)` (会話指定なし)。同じ利用者のどの会話の添付も、フォルダに保存できる。

### 2.6 RAG の HTTP: `GET /ai/chat/attachments/:id` と chat-ui の `attachmentPreviewUrl`

- `RAG/api/ai_chat.rs:426` `get_attachment`: `ai_chat_store.get_attachment(id, uid)` (`stores/ai_chat_store.rs:1586`、`find_attachment(..., None)`)。利用者で絞り、会話は見ない。id は添付の uuid、または ai-chat が付けた `server_file` の id。
- 行が無いときの代わりの枝 (`api/ai_chat.rs:436`、`ai_chat/chat_line.rs:36` `fetch_server_file`): id が `file_` で始まれば、その利用者の短いトークンで ai-chat の `GET /v1/files/<id>/content` を呼び、最大 16 MiB を返す。**会話に属するかを見ない**。ai-chat 側の持ち主の検査 (2.1) だけが効く。
- chat-ui: `~/Desktop/ai-chat/apps/chat-ui/src/MessageAttachments.tsx:46-57` と `ToolTraceView.tsx:412,479` が `attachmentPreviewUrl(serverId)` を img の src に使う。RAG のフロントは `/api/fs/ai/chat/attachments/<id>?preview=1` (`frontend-web/src/components/RagSystemChat/ragChatTransport.ts`、`__tests__/ragChatTransport.test.ts:30-35`)。URL は `id` だけで、会話も署名も含まない。`Cache-Control: private, max-age=31536000, immutable` (添付の行がある枝)。

### 2.7 無認証の配備 (参考)

`FS_NO_AUTH_UID` (`RAG/common/no_auth.rs:33-38`、既定 1000) の配備では、全員が同じ uid。RAG の「利用者」の壁も、ai-chat の end user の壁も、全員の間で 1 つ。dev・demo コンテナは無認証 (記憶のメモ: demo は無認証)。そこでは、別の人のチャットのファイルも、画面から同じように見える。

## 3. 別の会話のファイルが読める具体的な経路

別の**利用者**のファイルが読める経路は、読んだ範囲では無い。壁は 3 か所で効いている: RAG の SQL (`owner_uid`)、RAG の pool パス (`<uid>`、staged は `meta.uid` も検査)、ai-chat の持ち主 (短いトークンの end user)。

別の**会話** (同じ利用者) のファイルが読める経路:

| # | 経路 | 根拠 | 見える範囲 |
| --- | --- | --- | --- |
| A | 新しい会話のターンで、ai-chat がモデルに「前に置いたファイル」の一覧を渡す | `ports.rs:257`、`run.rs:364` | 他の会話の最新 20 件の名前・種類・大きさ・id。モデルはその `chat:<id>` を道具に渡せる |
| B | A の id で ai-chat の道具 (view_image・ffmpeg_convert・video_frames・media_transcript・run_code の input_files) が開く | `ports.rs:238,363`、`media.rs:606`、`run_code.rs:66`、`chat_files.rs:194` が必ず通る | 他の会話のファイルの中身。変換・フレーム・文字起こしの結果は、今の会話のファイルとして保存される |
| C | ai-chat の道具が「見つからない」と答えるとき、持ち主の最新 5 件の id を付ける | `ports.rs:274`、`media.rs:613` | A と同じ |
| D | ブラウザが `/ai/chat/attachments/<id>` を、会話と関係なく開ける。id が他の会話の添付 (uuid か `file_...`) でも通る | `api/ai_chat.rs:426-445`、`ai_chat_store.rs:1586-1607` | 他の会話のファイルの全部 (id を知っていれば)。モデルが A・C の id を本文に書けば、今の会話の画面から見える |
| E | RAG の `save_to_folder` が会話指定なしで添付を探す | `ai_chat/chat_files.rs:237-249` | 他の会話の添付をフォルダに保存 |
| F | ai-chat の files API は、短いトークンを持つ者 (= 利用者のブラウザからは RAG を通すので直接は無い) に対し、利用者の全ファイルを list できる | `file_api.rs:226` | RAG は list を呼んでいない (`services/chat_server/files.rs` は upload と content だけ)。ai-chat を直接たたく呼び手の話 |

再現手順 (推測。dev での実行はしていない): 会話 1 に画像 X を付けて送る → 新しい会話 2 を始め「前に置いたファイルを見せて」と頼む。A でモデルに X の `chat:file_…` が見え、`view_image` に渡せば B で開く。

効いている壁 (確認済み): RAG の道具 (`read_file` / `list_chat_files` / `open_original_file` など、`resolve_chat_file` を RAG の実装で通るもの) は、別の会話のファイルを断る (`chat_files.rs:310` の試験)。

## 4. yt-dlp と ffmpeg (ffprobe 含む) の呼び出し箇所

### 4.1 ai-chat (`CHAT`)

yt-dlp (4 つの道具、設定 `[turns] yt_dlp` が off なら出さない):

| 道具 | 場所 | 実行する者 | 入れ物 |
| --- | --- | --- | --- |
| `yt_dlp_info` / `yt_dlp_search` / `yt_dlp_download` / `yt_dlp_download_search` | `server/src/turns/ytdlp.rs` (`run`、`Converter::with_network` + `EgressProxy::start(EgressPolicy::public_web())`)。名前は `media.rs:67-70` | チャットサーバー (root) が、converter の利用者 (`ai-convert` 系、`setup/container/50-users.sh`) に落として起動。環境は空、ワークスペースは 1 回ごと、通信は公開 Web だけを通す中継経由 (`base/src/egress_proxy.rs`) | `deploy/yt-dlp/pyproject.toml` (+`uv.lock`、`requirements.txt` はハッシュ付き)。`setup/container/10-packages.sh:191-213` `install_yt_dlp` が `/var/lib/ai-chat-state/yt-dlp` の venv に入れ、`[turns] yt_dlp_program` (`.../bin/yt-dlp`) が指す。未設定なら `yt-dlp`、次に `python3 -m yt_dlp` (`ytdlp.rs:58`) |

- 順番待ち: ai-chat 自前の `Turns::media_run(token)` (`turns/mod.rs:250`)。トークンごとの枠 `media_runs_per_token` (既定 1) と機械全体 `media_runs` (既定 2) (`config.rs:58-59`)。ffmpeg と yt-dlp で共有。
- 承認: 一覧と検索は、会話が何かを読んだ後は確認待ち。ダウンロードは毎回確認待ち (`ytdlp.rs` 冒頭、`media.rs:415` `approval_of`)。
- 上限: 1 回 1 時間・info 120 秒・出力 16 MiB (`ytdlp.rs:30-33`)。保存先は持ち主の部屋の分 (`--max-filesize`、ワークスペースを `dir_bytes` で監視)。
- ネットワーク: 配備の nft で converter の他は網なし、yt-dlp だけホストの網 (`setup/container/85-loopback-guard.sh:8-14`)。

ffmpeg (ffprobe は本番コードに無い。`base/src/ffmpeg.rs` のテストだけ):

| 道具 | 場所 | 実行する者 |
| --- | --- | --- |
| `ffmpeg_convert` | `turns/media.rs:661-668` → `run_ffmpeg` (`media.rs:975`) | converter の利用者、網なし、入力は fd 経由で `format_whitelist` の入力の守り (`Converter::ffmpeg_input`、`base/src/ffmpeg.rs:174`)、出力は fd (`ffmpeg_output`)、`-fs cap`、30 分 (`FFMPEG_TIMEOUT`、`media.rs:77`)、`media_run` の枠 |
| `video_frames` | `media.rs:672-` → `frame` (`media.rs:705-710`) → 同じ `run_ffmpeg` | 同上 |
| 画像の縮小・向き直し (`view_image` の下) | `turns/pictures.rs:79` の「画像の子」(`Converter::in_workspace`)。ffmpeg ではない | converter の利用者 |
| 文字起こし (`media_transcript`)・音声の分離・音楽・動画生成など | AI-Router へのジョブ (`media.rs`)。ffmpeg は AI-Router 側 (4.2) | AI-Router |

ffmpeg の起動は `run_ffmpeg` の 1 か所だけ。`server/src/guards.rs:422` の番人 `ffmpeg_starts_in_one_place_through_the_input_guard` が見張る。

### 4.2 ai-router (`ROUTER`)

yt-dlp は無い (チャットとともに ai-chat へ移った。`core/src/converter.rs:391`、`router/src/guards.rs:125`、`setup/container/90-loopback-guard.sh:211`)。

ffmpeg / ffprobe は、どれも `core/src/ffmpeg.rs` の `ffmpeg()` / `ffmpeg_in()` / `ffprobe(path)` (入力の守り付き、`ffmpeg_input` と `ffmpeg_output`)。権限は converter の利用者 (または `core/src/convert_broker.rs` の変換用のブローカー、`PROGRAMS` に ffmpeg・ffprobe)。

| 呼び出し | 場所 | 順番待ち |
| --- | --- | --- |
| 文字起こし前の音声の切り出し | `core/src/transcription.rs:28-34` (`class: MediaJobClass`) | `arbiter::media` (`core/src/arbiter/media.rs`、`MediaJobClass`) |
| カバー曲の FLAC | `router/src/job_runner.rs:247-264` (`run_media(CONVERT_TIMEOUT, ConvertMedia)`) | 同上 |
| 動画ジョブの ffprobe | `router/src/video_job.rs:206` | (呼び元の枠) |
| Whisper サービスの WAV | `core/src/whisper_service/runtime.rs` | なし (WAV は呼び手が作る。`arbiter/media.rs` 冒頭) |

### 4.3 RAG-System (`RAG`)

yt-dlp は無い。残るのは道具の紹介文だけ: `ai_chat/chat_turn.rs:92` (プロンプト中に `yt_dlp_info / yt_dlp_search` の名前)、`ai_chat/util.rs:1` の冒頭コメント、`ai_chat/mod.rs:191` (`$RAG_DATA_DIR/tmp/chat` の説明)、`docs/setup.md:12` (yt-dlp を入れないと明記)、`core/src/setup_script.rs:512` (AI ノードの除外一覧)、`docs/AI_Chat.md:12,51,135,677`。`deploy/yt-dlp` は RAG に無い (`git ls-files` に yt-dlp のものは 0 件)。`Converter::with_network` と `EgressProxy` も RAG には無い (grep で 0 件)。

ffmpeg / ffprobe: すべて `core/src/ffmpeg.rs` (`ffmpeg()` `ffmpeg_in()` `ffprobe()`、入力の守り `DEMUXERS`・`fd_input_args`)、`core/src/converter.rs` の `Converter` (`new` 1009・`in_workspace` 1021・`through_broker` 1040・`run` 1323・`run_media` 1333・`run_media_blocking`)。

| 使い手 | 場所 |
| --- | --- |
| 動画のフレーム・音声の抽出 (RAG 索引・写真) | `common/video_extract.rs:102,256,319` (`MediaJobClass` を import) |
| 字幕の取り出し | `common/subtitles.rs:41,93` (`arbiter::media::acquire(class)`、91) |
| メタデータ (ffprobe) | `common/metadata_extractor.rs:68`、`common/media_probe.rs:119` (`probe_media`)、`common/thumbnail_maker.rs:37,106` |
| サムネイル・写真の派生 | `common/thumbnail_maker.rs`、`services/photo_derivatives.rs:194,260,816,904,978,1020`、`workers/thumbnail_worker.rs`、`workers/photo_preview_worker.rs` |
| 変換ジョブ (ユーザーが待つ) | `services/user_jobs/conversion.rs:127,174,203,282` (`MediaJobClass`)、`conversion_advanced.rs:432,468` (`run_media(..., ConvertMedia)`)、`separation.rs`、`dubbing.rs:148`、`upscale.rs:77` |
| 声の入力 (チャットの録音) | `ai_chat/voice.rs:126`、`media_probe::probe_media` (voice.rs:95、`chat_files.rs:139`、`uploads.rs:17,294`) |
| 能力の探り | `common/ffmpeg_capabilities.rs:134`、`common/hwaccel.rs:50,150`、`common/ffmpeg_containers.rs:205` (muxer 一覧) |

RAG の順番待ちの仕組み:
- `core/src/arbiter/media.rs`: `MediaJobClass` の優先度は `ConvertImage` > `ConvertMedia` > `Thumbnail` > `Preview` > `Storyboard` > `Index`。`MediaGate::acquire` (265)、`acquire(class)` (375)。最大スロット `MAX_MEDIA_JOB_SLOTS = 8`、変換は `convert_cap` で別に上限。別プロセス (索引ワーカー) はバックエンドの枠を借りる (`use_backend_gate`、`BACKEND_GATE`、`RemoteGate::acquire`:562)。API は `api/arbiter.rs`、状況は `stores/task_queue_store.rs:65` と `api/tasks.rs:123`。経緯は `docs/AI/prs/project-audit-subprocesses-2026-09-30.md` (PA-203、`media_jobs` と記す。いまの名は `common::arbiter::media`)。
- 子の側: `Converter::run_media` が枠を取ってから起動する。ブローカー経由の子では、枠を取ってからソケットへ送る (`converter.rs:1333-1339`)。
- 守り: ffmpeg の入力は fd 経由、demuxer の許可表 (`DEMUXERS`)、`fd` プロトコルだけ。`ffmpeg_output` は出力を fd。converter の利用者への降格・名前空間・cgroup は `core/src/converter.rs` (`can_start`:338、`prepare_cgroup`:451、`Workspace`:711)、`core/src/converter_sandbox.rs`。パーサの helper と変換用 uid は記憶メモの `parser-helper-and-converter-uids` を参照 (`/run/rag-system/converter-uids`)。

### 4.4 3 者の違い (事実)

| | ai-chat | ai-router | RAG |
| --- | --- | --- | --- |
| yt-dlp | 4 道具、`deploy/yt-dlp` の venv、`with_network` + `EgressProxy` | なし | なし (文書と紹介文だけ) |
| ffmpeg 起動 | `run_ffmpeg` 1 か所 (`ffmpeg_convert`・`video_frames`) | `ffmpeg()` 経由で数か所 | `ffmpeg()` 経由で多数 |
| ffprobe | 本番なし | `video_job.rs:206` | `media_probe`・`subtitles`・`metadata_extractor`・`thumbnail_maker`・`photo_derivatives`・`conversion` |
| 順番待ち | `Turns::media_run` (トークン 1 + 機械 2) | `arbiter::media` | `arbiter::media` (別プロセスは借りる) |
| 入力の守り | `Converter::ffmpeg_input` (`base/src/ffmpeg.rs:174`)。ROUTER・RAG の同名の写し | `core/src/ffmpeg.rs` | `core/src/ffmpeg.rs` |
| 利用者・サンドボックス | converter の利用者 (root から落とす)、網なし (yt-dlp だけ中継つき) | converter の利用者、ブローカー | converter の利用者、ブローカー |

ai-chat の `base/src/{converter,converter_sandbox,ffmpeg}.rs` は、ROUTER の `core/src/{converter,converter_sandbox,ffmpeg}.rs` の写しと書かれている (`converter_sandbox.rs:40` 付近、`ffmpeg.rs:23`)。RAG の `core/src/converter.rs`・`ffmpeg.rs` も同じ系統。

## 5. 未確認・気づいた点

- dev での再現は行っていない (頼まれていない)。A〜E はコードの読みからの推定。
- ai-chat 側の files API (F) を RAG 以外の呼び手が直接使うかは見ていない。
- ai-router にも `files` 表と holder の仕組みがある (`router/src/files.rs` 冒頭)。チャットの添付は ai-chat へ移っているが、RAG が AI-Router の files を会話の添付に使っているかは確認していない (`router_user.rs` は声と画像の説明だけ)。
- `chat_turn_files.rs` の `bring_in` は、そのターンの `files` (道具が作ったもの) だけを RAG の会話に写す。ai-chat の置き場の「前の会話の成果物」は、写し先の会話には現れない (写される前に別の会話の id で `find_in` が重複を除くだけ、`find_in(uid, Some(session), id)`)。
