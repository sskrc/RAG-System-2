# 監査 段 11: 子プロセスと一時ファイルの後始末 (2026-09-30)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 11。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## 共通部品

| 何を作ったか | どこ |
| --- | --- |
| `process::run(command, limit)`: kill_on_drop を付け、stdout・stderr を並行に読み、`limit` を過ぎたら kill して wait してから `TimedOut` を返す | `common/process.rs` |
| `process::run_media_command(command, limit, class)`: メディアジョブのゲートで順番を取ってから `run`。枠は子が終わる (か kill して reap する) まで持つ。ゲートは `MediaGate` トレイトで受け、今は `media_jobs` の実装 1 つ (PA-203 でプロセス間で共有する実装に差し替える)。`run_gated` はゲートを渡す版 (テストで使う) | 同上 |
| `process::run_blocking(command, limit)`: 同期のコード用。両方のパイプを別スレッドで読み切り、期限を過ぎたら kill して wait。索引ワーカーの `run_extraction_command` (pdftotext・soffice) はこれの薄い包みにした | 同上、`workers/rag_index_worker/documents.rs` |
| `scratch::ScratchPath`: drop でファイルかディレクトリを消す (`keep()` で手放せる)。同じ役目の型 4 つ (code_sandbox の TempRoot・チャットのメディアの ScratchFile・写真索引の ScratchDirectory・索引ワーカーの TempWorkspace) をこれに替えた。TempWorkspace は Clone できたので、写しの drop で使用中のディレクトリが消えうる形だった | `common/scratch.rs` ほか 5 ファイル |
| `scratch::work_dir(kind)` (`$RAG_DATA_DIR/tmp/<kind>`、無ければ一時ディレクトリの下) と `clear_work_dir(kind)` (起動時の掃除): PA-103 で使う | `common/scratch.rs` |

## PA-99 (medium): 変換ジョブをキャンセルしても ffmpeg が止まらず、ゲートの枠だけが空く

`cancel_job` は `JoinHandle::abort()` を呼ぶだけで、ffmpeg は kill_on_drop 無しで spawn されていたので、タスクが消えても変換は最後まで走り続けた。枠 (permit) はタスクと一緒に drop されて空き、次の変換が入った。途中まで書いた出力も残った。

| 何を変えたか | どこ |
| --- | --- |
| キャンセルは abort ではなく CancellationToken に合図する。枠を待っている間なら枠を取らずに終わる。ffmpeg の実行中なら、子を kill して wait し、`Interrupted` を返す。タスクは途中の出力を消してから枠を返す。状態は `Cancelled` のままで、ソフトウェアでの再試行も失敗の記録もしない | `workers/ffmpeg_worker.rs` |
| ffmpeg に kill_on_drop を付ける (タスクがほかの理由で消えても止まる)。長さを測る ffprobe は `process::run` で 60 秒まで | 同上 |

変換は進捗を ffmpeg の stdout から 1 行ずつ読むので、出力をまとめて集める汎用のランナーには通していない。同じ性質 (kill_on_drop・キャンセルでの kill と wait) を変換の側に入れた。

### 確認

- `cargo test --lib` 683 件 (足したもの 6 件: `run` は期限を過ぎた子を kill して 5 秒未満で返り、ふつうの子の出力を集める / `run_blocking` も同じ / 枠は子が終わるまで、期限切れのときは kill の後まで持つ (数えるゲートを渡して見る) / ScratchPath は drop で消え、`keep` で残る / 本物の ffmpeg で 20 秒の動画を webm に変換し始め、書き始めたところでキャンセルすると、タスクが終わり、状態は Cancelled、途中の出力は無く、`pgrep` に ffmpeg が残っていない)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): 起動は変わらない。変換のキャンセルは共有 dev に書くことになるので、実機では単体テストの本物の ffmpeg で見た。

## PA-139 (low)・PA-249 (low)・PA-254 (low): 字幕・メディアの調査・写真索引の ffmpeg / ffprobe がゲートも時間の上限も持たない

- PA-139: 字幕の抽出 (ffprobe でトラックを探し、ffmpeg で webvtt に取り出す) は media_jobs のゲートを通らず、`tokio::time::timeout` で `.output()` を包んでいたので、時間切れでも子は走り続けた。
- PA-249: media_probe.rs の ffprobe も同じで、フレームの抽出は枠を取ってから時間切れで枠を返し、ffmpeg を残した。
- PA-254: 写真索引の顔検出用のフレーム抽出 (ffprobe と、最大 N 枚ぶんの ffmpeg) はゲートを通らず、時間の上限も無かった。

| 何を変えたか | どこ |
| --- | --- |
| 字幕は `transcription_from_subtitles(path, name, class)` がゲートで 1 回枠を取り、ffprobe と ffmpeg の両方を `process::run` (120 秒) で走らせる。クラスは呼び手が決める (バックエンドの API と索引の inline は Index、チャットは ConvertMedia)。API が外で取っていた枠は中へ移した (1 枠の構成で二重に取ると詰まる) | `common/subtitles.rs`、`api/media_meta.rs`、`ai_chat/media.rs`、`workers/rag_index_worker/ingestion.rs` |
| `probe_media` の ffprobe は `process::run`、`extract_frame_jpeg` は `process::run_media_command` (枠は ffmpeg が終わるまで) | `common/media_probe.rs` |
| 写真索引の ffmpeg / ffprobe は全部、`probe` (ffprobe、60 秒) と `extract` (ffmpeg、Index のゲート、1 フレーム 120 秒・キーフレームの 1 パス 30 分) を通す。キーフレームの 1 パスが先に取っていた枠は `extract` の中に移った | `workers/photo_index_worker.rs` |

### 確認

- `cargo test --lib` 683 件 (ランナーのテストは共通部品で足したもの)。clippy 0 件。
  - 途中で一度、コードサンドボックスの実行のテスト 3 件が落ちた。PA-99 のテストが 720p の動画を作ってエンコードしていた重さで、時間制限のあるテストが間に合わなかった。PA-99 のテストの素材を 320×240・10 秒に小さくし、全部を 2 回続けて通した。
- dev の実機 (release ビルドを入れて再起動): FUSE の `/_s11/clip.mkv` (SRT 字幕を持つ 4 秒の動画) を置くと、whisper の子はバックエンドの字幕の API から `provider=subtitles` の文字起こしを受け取り、索引は `ok`、写真の索引 (顔・CLIP のフレーム抽出を通る) も `ready`。フォルダは消した。

## PA-159 (medium)・PA-263 (low): サムネイルの ImageMagick に時間の上限が無く、規約の小さな抜けがいくつか

- PA-159: thumbnail.rs の `run_imagemagick` と `run_imagemagick_with_input` は `output()` / `wait_with_output()` で、時間の上限も kill も無かった。どちらも media_jobs の枠の中 (spawn_blocking) で走るので、固まった 1 本が枠を無期限に占めた。
- PA-263: (1) env の読み方の検査 (common/env.rs のテスト) が `std::env::var_os` を見ておらず、documents.rs の `which` がそれで PATH を読んでいた。(2) yt-dlp の出力名は共通の `validate_component_name` を通さず、空・`.`/`..`・NUL だけを自前で見ていた (制御文字や長すぎる名前が通った)。(3) 高解像度化の ImageMagick の予備のデコーダは、ゲートの外で上限無しに同期で起動していた。(4) コメントが文書をパスで指している。

| 何を変えたか | どこ |
| --- | --- |
| ImageMagick は `-limit memory 1GiB -limit map 2GiB -limit time 90` を付け、`process::run_blocking` (120 秒) で走らせる。標準入力に渡す版は、新しく足した `run_blocking_with_input` (入力は別スレッドで書く)。JxrDecApp と heif-thumbnailer も `run_blocking` | `common/thumbnail.rs`、`common/process.rs` |
| files.rs のサムネイルの ffmpeg・ffprobe・ImageMagick も `run_blocking` (120 秒)。ImageMagick には同じ `-limit` | `api/files.rs` |
| `run_blocking` の待ちは 1 ms から 50 ms まで倍々に伸ばす。50 ms 固定だと、数 ms で終わる呼び出しがどれも 50 ms かかり、テスト全体が 7 秒から 29 秒になった | `common/process.rs` |
| (1) 検査に `var_os` を足し、`which` は `env::env_raw("PATH")` で読む。(2) yt-dlp の出力名は最後の要素を取ってから `validate_component_name`。(3) 予備のデコーダは `run_media_command_blocking` (ConvertImage のゲート、120 秒、blocking のスレッドから現在のランタイムでゲートを待つ)。(4) 今のコードには、文書をパスで指すコメントが残っていなかった | `common/env.rs`、`workers/rag_index_worker/documents.rs`、`ai_chat/operations.rs`、`workers/image_upscale_worker.rs` |

policy.xml の硬化 (PA-154) は段 18 のまま。

### 確認

- `cargo test --lib` 683 件 (ランナーのテストに、1 MiB を標準入力に渡しても詰まらないことを足した)。clippy 0 件。`scripts/check-settings-registry.sh` は (a)〜(c) とも OK。
- dev の実機 (release ビルドを入れて再起動): FUSE の `/_s11t/` に置いた SVG (ImageMagick の経路) と PNG の両方にサムネイル (webp) ができた。フォルダは消した。

## PA-104 (medium)・PA-96 (medium)・PA-103 (medium): 一時ファイルが残り、しかも RAM の上にある

- PA-104: whisper サービスは受け取ったメディアを `/tmp/whisper-svc-*` に書き、文字起こしが終わった後に消していた。途中で要求が切れる (クライアントの切断でハンドラの future が drop される) と、消すところに届かなかった。whisper.cpp の CLI も kill_on_drop 無しで起動していた。
- PA-96: 索引ワーカーの `download_to_temp` は、途中でチャンクの受信や書き込みに失敗すると書きかけのファイルを消さなかった。全体で 300 秒の時間切れがあり、大きな動画では毎回そこで切れた。
- PA-103: 変換の出力・高解像度化の作業ファイル・whisper の受け取ったメディアは `std::env::temp_dir()` に置かれた。セットアップが作るコンテナでは `/tmp` は tmpfs (dev で 16G) で、消されるまでメモリを占めた。

| 何を変えたか | どこ |
| --- | --- |
| whisper サービスは受け取ったメディアを `ScratchPath` にする (要求がどこで終わっても消える)。whisper.cpp を起動する `run_command_with_live_logging` に kill_on_drop、音声の正規化の ffmpeg は `process::run` (1 時間) | `workers/whisper_service.rs`、`workers/rag_index_worker/documents.rs`、`workers/rag_index_worker/whisper.rs` |
| `download_to_temp` は `ScratchPath` を返す (書きかけも含めて drop で消える)。時間の上限は「応答が来るまで」と「チャンクの間」の無通信の時間 (呼び手の 300 秒のまま) にした。Content-Length が作業ディレクトリの空きより大きければ、始める前に断る (`refuse_if_too_large`、空きは statvfs)。呼び手 3 か所はガードを持ち、終わりに drop する | `workers/rag_index_worker/backend.rs`、`ollama.rs`、`whisper.rs`、`ingestion.rs`、`common/scratch.rs` (`free_bytes`) |
| 作業ディレクトリを `$RAG_DATA_DIR/tmp/<kind>` (データのディスク) にした: `conversions` と `upscale` (バックエンド)、`whisper` (whisper サービス)、`index` (索引ワーカーのダウンロードと文書の作業場)。どれも持ち主のプロセスの起動時に中身を消す (前の実行が途中で落ちて残したもの。変換と高解像度化のジョブはメモリにしか無いので、再起動の後は誰も取りに来ない) | `workers/ffmpeg_worker.rs`、`workers/image_upscale_worker.rs`、`workers/whisper_service.rs`、`workers/rag_index_worker/mod.rs`・`documents.rs` |
| アップロードの一時ディレクトリの既定を、設定表で `$RAG_CONTAINER_DATA_DIR/tmp/uploads`、Rust で `work_dir("uploads")` にした。プールと同じディスクになるので、PA-201 の取り込みが rename で済む | `async-setup.sh`、`docs/settings-reference.toml`、`api/upload.rs` |

dev の backend.env は前の setup が書いた `FS_UPLOAD_TEMP_DIR='/tmp/rag-system-uploads'` のままなので、アップロードが移るのは次の setup から。

### 確認

- `cargo test --lib` 684 件 (足したもの 1 件: 1 チャンク送って止まる応答は 300 ms の無通信で失敗し、作業ディレクトリに書きかけが残らない。空きの判定は別に確かめる)。clippy 0 件。`scripts/check-settings-registry.sh` は (a)〜(c) とも OK。
- dev の実機 (release ビルドを入れ、バックエンド・索引ワーカー・whisper サービスを再起動): `/srv/rag-data/tmp/` に conversions・index・upscale・whisper ができた。FUSE の `/_s11w/tone.mp4` (字幕の無い 5 秒の動画) を置くと、whisper の子がダウンロードし、whisper サービスが whisper.cpp で文字起こしして (3.2 秒) `ok`。終わった後、`tmp/index` と `tmp/whisper` は空。フォルダは消した。

## PA-53 (medium)・PA-199 (medium)・PA-252 (low)・PA-251 (low): チャットの操作が一時ファイルと GPU の優先権を残す

- PA-53: yt-dlp の操作は `/tmp/rag_ytdlp/<uuid>/` にダウンロードし、import_file (コピー) で取り込んだあと、そのディレクトリを成功でも失敗でも消さなかった。
- PA-199: チャット用の仮置きのアップロード (最大 2 GiB) を消すのは、同じ uid が次にアップロードしたときだけで、二度とアップロードしなければ永久に残った。受信中に切れた `<id>.part` も残った。
- PA-252: 確認待ち操作の実行 (POST /ai/operations/execute) は yt-dlp のダウンロードをハンドラの中で待つ。再読み込みなどで要求が切れると、yt-dlp は kill されずに走り続け、取り出し済みの確認待ちの操作は戻されずに消えた。
- PA-251: チャットの GPU 優先権のガードに Drop が無く、`finish()` を通らずにターンが終わると (実際にはターンの中の panic)、更新タスクが優先権を張り続け、同じ GPU グループのバッチ処理が再起動まで止まった。

| 何を変えたか | どこ |
| --- | --- |
| yt-dlp の出力先は `$RAG_DATA_DIR/tmp/chat` の下の `ScratchPath` のディレクトリ (どこで終わっても消える)。取り込みは `import_uploaded_file` (同じディスクなので rename)。write_file の一時ファイルも同じ置き場の `ScratchPath`。バックエンドの起動時に `tmp/chat` を掃除する | `ai_chat/operations.rs`、`api/mod.rs` (`CHAT_WORK_KIND`) |
| `run_staged_upload_sweeper`: 1 時間ごとに、全 uid の仮置きのうち 24 時間より古いものを消す。受信中の `.part` は `ScratchPath` で、rename で置いたら手放す | `ai_chat/uploads.rs`、`ai_chat/mod.rs`、`api/mod.rs` |
| 確認待ち操作の実行本体は `tokio::spawn` の中で走らせ、ハンドラはその終わりを待つ。要求が切れても操作は最後まで走り、失敗なら確認待ちに戻す。yt-dlp は kill_on_drop | `ai_chat/runtime.rs`、`ai_chat/util.rs` |
| `ChatGpuPriorityGuard` の後始末 (更新タスクを止め、優先権を放す) を Drop に移した。`finish()` は drop するだけ | `ai_chat/runtime.rs` |

### 確認

- `cargo test --lib` 685 件 (足したもの 1 件: ガードを持ったタスクが panic すると、そのグループの優先権が消える)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): `/srv/rag-data/tmp/chat` ができた。yt-dlp とチャットのアップロードの掃除・切断は、外部のネットワークや共有 dev への書き込みが要るので、実機では起こしていない。

## PA-141 (low)・PA-134 (low): whisper.cpp のログが溜まり続け、削除済みのファイルの派生物が残る

- PA-141: whisper.cpp の CLI は、実行のたびに `logs/native/whisper-cpp/<時刻>-<uuid>.log` を 1 つ作り、消さなかった。
- PA-134: メディアの派生物 (EXIF・文字起こし・フレームと静止画のキャプション) の upsert は、先に `INSERT OR IGNORE INTO blobs` をしていた。調べている間にファイルが消されると、消えた blob の行を作り直し、その派生物がどこからも辿れないまま永久に残った。

| 何を変えたか | どこ |
| --- | --- |
| ログは `whisper-cpp.log` 1 つに追記し (実行ごとに `---` で区切る)、10 MiB を超えたら `whisper-cpp.log.1` に移してから書く (1 世代だけ残す) | `workers/rag_index_worker/whisper.rs` |
| 派生物の upsert 4 つは、その blob を持つ inode が無ければ何も書かない (`blob_has_inode`) | `stores/media_metadata.rs` |
| `remove_orphans`: inode の無い blob の派生物を 4 表から消す。バックエンドの起動時に 1 回 | 同上、`api/mod.rs` |

### 確認

- `cargo test --lib` 686 件 (足したもの 1 件: inode の無い blob の文字起こしは書かれず、前に書かれた孤児は起動時の掃除で消え、ほかは残る)。inode 無しで派生物を書いていた既存のテスト 4 件は、先にファイルを作るようにした。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): 読み取りで数えると、dev の DB に孤児は 4 表とも 0 件 (768・775・14・750 行のうち)。起動は変わらない。whisper.cpp の CLI は whisper-server の予備でしか走らないので、ログの追記は実機では起こしていない。

## PA-203 (medium・L): RAG の索引ワーカーは別のプロセスなので、media_jobs のゲートが別物になる

`media_jobs` のゲートはプロセスごとの `static` で、RAG の索引ワーカー (rag-index-worker.service) はバックエンドとは別のゲートを持っていた。「索引の抽出は一番後ろ」の優先度も、同時に走る数の上限も、2 つのプロセスの間では効かず、索引ワーカーの ffmpeg は、利用者が待つ変換やサムネイルに関係なく自分の枠の数だけ走った。規模が L なので方針は [media-job-gate-shared-2026-09-30.md](../plan/done/media-job-gate-shared-2026-09-30.md) に切り出した。

| 何を変えたか | どこ |
| --- | --- |
| 本物のゲートはバックエンドの 1 つだけにし、ほかのプロセスはその枠を借りる。バックエンドの `LeaseTable` は、借りる要求を自分のゲートの同じ待ち行列に同じ優先度で並べ、取れたら lease (期限 30 秒) として持つ。heartbeat で延び、返されるか期限が切れたら (借り手が落ちた) 枠を戻す (5 秒ごとの見回り) | `workers/media_jobs.rs` |
| 内部 API: `POST /api/v1/internal/media-jobs/{acquire,heartbeat,release}` (内部トークン)。acquire は最大 20 秒待ち、取れなければ 204 で、借り手が並び直す | `api/media_jobs.rs`、`api/mod.rs` |
| 借りる側 `RemoteGate`: 取れるまで並び直し、持っている間は 10 秒ごとに heartbeat し、drop で返す。バックエンドに届かないとき (再起動中) は 2 秒おきに試し、エンドポイントが無い・トークンが通らないときは、それ以降このプロセスのゲートに落として ERROR を出す (設定の誤りで索引が止まらない)。`media_jobs::acquire` が、プロセスの設定で手元のゲートか借りる方かを選ぶので、呼び出し側 (12 か所と `MediaGate`) は変えていない | `workers/media_jobs.rs` (`MediaJobPermit` は手元の枠か借りた枠を持つ) |
| 索引ワーカーは起動時に借りる方にする (`use_backend_gate`) | `workers/rag_index_worker/mod.rs` |
| ゲート自身: 待つのをやめた呼び手 (時間切れ・取り消し・20 秒ごとに並び直す借り手) は、次に枠が空くまで待ち行列に残り、待ちの数にも数えられていた。今はその場で列から抜ける (`QueuedWaiter`) | `workers/media_jobs.rs` |

### 確認

- `cargo test --lib` 715 件 (足したもの 3 件: 貸した枠は返すまでゲートの枠で、更新した lease は残り、更新しない lease は見回りで戻り、時間切れで待つのをやめた借り手は待ち行列に残らない / 偽のバックエンドを立てて、1 枠のゲートを塞いだ状態で、別のプロセス役の Index の借り手が先に並び、後からバックエンドの ConvertImage が並ぶと、ConvertImage が先に取り、借りた枠は drop の後に HTTP で返る / 貸さないバックエンドでは手元のゲートに落ちる)。clippy 0 件。
- dev の実機 (release ビルドを入れてバックエンドと索引ワーカーを再起動): 索引ワーカーは「media job slots are borrowed from the backend's gate」を出して起動する。内部トークンで acquire は 200 (0.33 秒)、heartbeat は 204、release は 204、返した後の heartbeat は 404、知らない class は 400、トークン無しは 403。索引ワーカーが実際に ffmpeg を走らせる場面は、索引の要る新しいファイルを置くことになるので見ていない。

## PA-330 (low): Whisper のサービスの一時ファイルを、索引ワーカーの起動が消していた

Whisper のサービス (`whisper_service`、別のプロセス) は、索引ワーカーと共有する `WhisperRuntime::transcribe_via_server` で文字起こしする。その WAV は `temp_workspace` を通って索引ワーカーの一時ディレクトリ (`$RAG_DATA_DIR/tmp/index`) に置かれ、索引ワーカーは起動のたびにそのディレクトリを空にする (PA-104)。文字起こしの途中で索引ワーカーが再起動すると、サービスの WAV が消えてその文字起こしが失敗した。段 18 のエージェントがコードを読んで見つけたもので、手で読んで確かめた (実機では起こしていない)。

| 何を変えたか | どこ |
| --- | --- |
| `WhisperRuntime::from_env(work_kind)` で、作る側が自分の一時ディレクトリの種類を渡す (索引ワーカーは `index`、Whisper のサービスは `whisper`)。WAV と書き起こしの作業場所はそこに作る | `workers/rag_index_worker/whisper.rs`、`workers/rag_index_worker/config.rs`、`workers/whisper_service.rs` |

### 確認

- `cargo test --lib` (足したもの 1 件: サービスの作業場所は `tmp/whisper`、索引ワーカーのは `tmp/index` の下)。全体 757 件が通り、clippy 0 件。
