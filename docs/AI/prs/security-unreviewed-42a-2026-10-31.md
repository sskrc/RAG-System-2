# 4 回目の精査で見ていなかった範囲: キーフレーム・可視性の再計算・派生物の容量 (42a)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 42a。
調査: [security-leftovers-remaining-2026-10-31.md](../research/open/security-leftovers-remaining-2026-10-31.md) の 42。

読んだ範囲は 3 つ。3 つとも欠陥があった。

## 1. 動画のキーフレームを 1 回の解析に送るときの大きさ

### 欠陥

- 写真の索引は、動画の全キーフレーム (1 秒に 2 枚まで、4 時間分で最大 28,800 枚) を `prepare_clip_inputs` で読み、1 つの子タスクの入力にする。
- `photo_batch_is_full` は「最初のタスクは必ず入れる」ので、キーフレームの多い動画は 1 回の `AiService::batch` に全部が載った。
  リクエストの本体・サービスの復号・メモリ上の `VideoFrame` が、枚数に比例して増えた。
- 返事は 1 枚ごとに 1 つのベクトルで、`AI_RESPONSE_MAX_BYTES` (16 MiB) まで読む。1,200 枚前後から返事が上限を超え、動画の解析が丸ごと失敗した。

### 変えたこと

- `core/src/ai_service_client/mod.rs` の `batch` が、画像を 32 枚・32 MiB (最初の 1 枚は必ず入る) ごとの要求に切って順に送り、結果を入力の順につなぐ。
  顔・CLIP のどちらも、AI サービスへの要求はここ 1 か所を通る。
- `common/video_extract.rs` の `keyframes_in_one_pass` が、間引いた後のキーフレームを最大 1,200 枚に、等間隔で絞る (`KEYFRAME_KEPT_MAX`)。メモリ上に読む量とリースの時間を抑える。

### 確かめたこと

- `cargo test -p rag-core --lib ai_service_client`: `a_batch_is_cut_by_count_and_by_bytes` (切り方)、`a_long_batch_is_sent_in_pieces_and_joined_in_order` (69 枚が 3 回に分かれ、順につながる。直す前は 1 回の要求で、2 回目の先頭の番号が 0 にならない)。20 件通る。
- `cargo test -p fs --lib too_many_keyframes_are_sampled_evenly` が通る。

## 2. 可視性の再計算が書き込みの接続を占める時間

### 欠陥

- 変更ごとの再計算 (`visibility_after_change`) は、その変更の transaction の中で、変わった祖先だけを上へたどる。ここに欠陥はない。
- 起動のあと、背景のスレッドが検査で食い違いを見つけると `rebuild_visibility` が全フォルダを 1 つの transaction で書き直す。
  その間、1 本だけの書き込み接続 (`Database::writer()`) をずっと持ち、サーバーの全部の書き込みが待った。大きな木では分単位になる。

### 変えたこと

- `storage/tree.rs` の `rebuild_visibility` を、深いフォルダから 200 個ずつの transaction に分け、間で書き込み接続を放す。
  途中に入った変更は自分の transaction でその変更のフォルダの集合を直すので、順序は崩れない。

### 確かめたこと

- `cargo test -p fs --lib visibility`: 新しい `the_visibility_rebuild_frees_the_writer_between_batches` が、バッチの間に書き込み接続で書く (放していなければ止まる)。1 件ずつのバッチで 2 件を書き直し、直後の再実行は 0 件。既存の `wrong_visibility_sets_are_found_and_rebuilt` も通る。

## 3. アップロードの後に作る派生物が、容量の下限に数えられているか

### 欠陥

- アップロードと、サーバー側のコピー・変換・アップスケールは、`common::disk_floor` の空き容量の下限 (`FS_UPLOAD_MIN_FREE_BYTES`) を守る。
- アップロードの後に作る HEIC の全解像度 PNG・写真と動画のプレビュー・サムネイルは、この下限を通らなかった。
  アップロードが下限で止まった後も、派生物が残りの空きを使い切れた (全解像度 PNG は 1 枚で数十 MB から)。
- 共有の割り当て (`share_uploads` の利用者ごとの量) は、利用者のバイトを数える仕組みで、サーバーが作る派生物は対象でない。これは意図どおり (派生物は所有者の容量でなくプールの容量)。直したのは下限の側。

### 変えたこと

- `services/photo_derivatives.rs` に `derivative_room` を足し、HEIC の PNG (256 MiB)・画像プレビュー (64 MiB)・動画プレビュー (512 MiB) は、作る前に `admit_server_write` で見込みを確保する。
  サムネイル (`workers/thumbnail_worker.rs`) は、できあがった大きさで確保してから書く。
- 足りなければ、派生物は作らず (サムネイルは印も付けず)、後の巡回でやり直す。

### 確かめたこと

- `cargo test -p fs --lib photo_derivatives`: `a_derivative_is_made_only_within_the_floor` (下限が大きいと断り、小さいと通る)。
- 派生物の試験 (`photo_derivatives`・`thumbnail_worker`・`video_extract`・`photo_index_worker`) 36 件が通る。

## 残したこと

- 顔のクロップ・ストーリーボードの書き込みは、小さいのでこの下限には通していない。
- 実機 (dev) で下限に近いディスクでの確認はしていない。

- rag-system-dev の release を HEAD (6ce3e275) の clean-src から作り直し、`rag-backend` と `rag-index-worker` が起動することを確認した (サーバーの変更を含む 42a・42d の反映)。
