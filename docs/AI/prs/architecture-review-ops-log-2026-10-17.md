# ジョブの失敗の記録先を ops_log 1 つにした (段 J6、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 J6 (AR-52)。前の段: `architecture-review-fs-subscriber-2026-10-17.md`。

ジョブの記録には 4 つの手段があり、ワーカーごとに選び方が違った。

- `log_event`: VFS (`vfs/def.rs`)・木 (`TreeStore::log_event`)・RAG のイベントと見回り・変換・高解像度化。
- 監査表 (`log_audit`): 変換と高解像度化は、試行の成功も失敗も行にしていた。RAG のインデックスのワーカーは、HTTP で全部の段 (成功も) をバックエンドに送り、行にしていた。
- tracing だけ: サムネイル・メディアのメタデータ・写真のインデックス・ミラーの同期。

そのため、アプリのログの画面に出るのは変換・高解像度化・RAG の失敗だけだった。サムネイル・メタデータ・写真の失敗は journal にしか出ず、「サムネイルが出ない」を画面から追えなかった。逆に、RAG の段の成功は 1 ファイル 5 行ほどになり、失敗を埋もれさせていた。

## 変えたこと

### 記録の決まり

- 利用者から見えるものが欠けた失敗は `fsops::ops_log::OpsLog` に書く。journal (`tracing::error!`) と監査表の行の両方に出る。
  - 欠けるもの: サムネイル・メタデータ・写真のインデックス・RAG のインデックス・ミラーの写し・変換や高解像度化の出力。
  - 行の action は `failed`、status は 1。source はジョブの名前 (`thumbnail`・`metadata`・`photo`・`index`・`mirror`・`conversion`・`upscale`)。
- それ以外のジョブの報告は診断で、journal だけに出す (`tracing`)。
- 層は fsops。木 (storage) と監査表 (stores) を読み、利用者の主グループ (`fsops::actor`) を使う。`FileOps::ops_log()` と `AppContext::ops_log()` から作る。

### 行の持ち主

- `file_failure(job, ino, error)`: ファイルの失敗。行は持ち主のもので、パスで名前を書く。ファイルが消えていれば、システムの行 (`audit::SYSTEM_UID`、管理者が読む) になる。
- `content_failure(job, uuid, step, target, error)`: 中身の uuid で名前を言われる失敗 (インデックスのワーカー、キュー)。ファイルがあれば `file_failure` と同じ行で、詳細は「段: 理由」。無ければ `target` の名前でシステムの行にする。
- `job_failure(job, uid, target, error)`: 利用者が始めたジョブの失敗。行は始めた人のもので、作るはずだった名前を書く (サーバーのパスは書かない、SC-37)。

### 書く場所

- サムネイル: イベントからの生成の失敗。30 分ごとの見回りの失敗は journal だけ (同じファイルが失敗し続けると、見回りのたびに行が増えるため)。
- メディアのメタデータ: イベントの処理の失敗。
- 写真: どの段も解析できなかった結果 (`error`)。キューが諦めたタスク。
- RAG のインデックス:
  - ワーカーは失敗した段だけを送る (`post_failure`、`POST /api/v1/worker/logs`)。成功した段は送らず、自分の journal に出す。
  - キューが諦めたタスク (試行切れ・lease の切れ) も行にする。キューの `TaskOutcomes::failed` が `last_error` を受ける (`FailedTask.last_error`)。
- ミラー: 写しの失敗と見回りの失敗。前は ino 0 の行にしていた。
- 変換: ffmpeg の失敗 (終了コード付き)・出力が無い・取り込めなかった。
- 高解像度化:
  - 入力の準備の失敗と、全部の試行の失敗。
  - 1 回ごとの試行の成功と失敗は、journal だけに出す (前は監査表の行だった)。
  - 開始と停止は利用者の操作なので、行のまま残した。

### 消したもの

- `TreeStore::log_event` と、VFS の `log_event`・`log_error`。FUSE の失敗は errno で呼び手に返り、journal に出す。
- `api/logs.rs` の `audit_row_owner`・`SYSTEM_AUDIT_UID` (`audit::SYSTEM_UID` 1 つにした)。
- 変換と高解像度化のマネージャが持っていた `TreeStore`。行を書くためだけに持っていた。

## 確かめたこと

- 全体の試験 (Rust 1544 件)・clippy が通った。足したり直したりした試験は次のとおり。
  - ファイルの失敗は持ち主の行で、パスと理由が付く。ジョブの失敗は始めた人の行になる (`a_failure_is_a_row_of_whose_it_is`)。
  - インデックスのワーカーが送る失敗は、ファイルの持ち主の行 (パスで名前を書く) になる。消えたファイルはシステムの行になる。
  - キューが諦めた `rag_index` と `photo_index` のタスクは、持ち主の行になる (詳細は `queue: <最後の理由>`)。`rag_delete` は行にしない。
  - 変換の失敗は `conversion` / `failed` の行で、持ち主のものになる。
- dev に入れて確かめた。
  - 中身が乱数の `.wav` を置いて mp3 への変換を始めた。
    - `conversion failed  j6-broken.mp3  FFMPEG exited with exit status: 183: … (exit 183)` が持ち主 (uid 1000) の行に出た。
  - 中身が乱数の `.wav` と小さな JPEG を置いた。
    - `.wav` は `index failed  /j6-broken2.wav  transcribe: … ffmpeg could not extract the audio: …` の 1 行だけが出た (ino 付き、持ち主の行)。
    - JPEG は `rag_index_state` が `ok` になり、インデックスの行は 1 行も出なかった。段の成功 (`stage=embed`・`upsert`・`complete`) はワーカーの journal に出ている。
- サムネイル・メタデータ・写真の失敗の行は、dev では起こしていない。どれも試験で確かめた `OpsLog` の関数を呼ぶだけ。
  - サムネイルとメタデータは、I/O の失敗のときだけ `Err` になる。
  - 写真の `error` は、AI のサービスが処理で失敗したときに出る (読めない入力は `skipped`)。
