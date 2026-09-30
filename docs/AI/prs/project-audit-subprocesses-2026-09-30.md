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
