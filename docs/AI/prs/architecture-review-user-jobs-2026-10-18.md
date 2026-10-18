# 利用者が待つジョブを枠組み 1 つにした (段 J8、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 J8 (AR-50・AR-51)。前の段: `architecture-review-ext-info-2026-10-18.md`。

変換と高解像度化は、利用者が始めて待つジョブだ。どちらも、バックエンドのマネージャ・API の 6 つのルート・チャットからの開始・フロントの service と provider を、別々に 2 本ずつ持っていた。片方に入れた修正は、もう片方に入っていなかった。

| 項目 | 変換 | 高解像度化 |
| --- | --- | --- |
| 取り消し | 合図を送り、ffmpeg を止めて待つ (PA-99) | タスクを abort する (`kill_on_drop` 頼み) |
| 利用者ごとの上限 (SD-19) | あり | なし (全体の並列数 1 だけ) |
| 進み具合の通知 | フロントが 1 秒ごとに問い合わせ、失敗すると待ちを伸ばす | ジョブごとの SSE と、1 秒ごとの問い合わせを同時に |
| 取り消しの応答 | 204 | JSON |
| ダウンロードのヘッダ | 共通の関数 (SR-55) | 手で組み立て |
| チャットが付ける出力の名前 | `{stem}_{uuid}.{fmt}` (API は `{stem}.{fmt}`) | 名前に乱数 |

`sanitize_filename_piece` は、チャットと API に同じ中身の写しがあった。変換先の形式の一覧も、チャットだけが別に持っていた。写真のインデックスは、変換のマネージャの活動を見て止まり (`ai_index_require_idle`)、RAG のインデックスは止まらなかった。

## 変えたこと

### 枠組み (`services::user_jobs`)

- `UserJobManager` の 1 つが、ジョブの全部を持つ。
  - ジョブの表と変化の知らせ (broadcast、持ち主の uid 付き)。
  - 上限: 1 人あたり待ち・実行が 8 件、同時に走るのは 2 件。全体で 64 件。種類によらず数える。
  - 取り消し: 合図を送ると、仕事が道具を止め、終わるのを待ってから返る。そのあとで作業ディレクトリを消す (PA-99 を両方に)。
  - 出力の扱い:
    - フォルダに入れる場合は、持ち主の書き込み権を入れるときに確かめ直し、空いている最初の名前で入れる (`FileOps::create_unique`、`Origin::Spent`)。
    - ダウンロード用なら、作業ディレクトリに残す。
  - 失敗の記録: `ops_log::job_failure` (始めた人の行)。開始の行も枠組みが書く。
  - 掃除: 1 時間ごとに、1 日を過ぎた終わったジョブと、どのジョブも指さないディレクトリを消す。
- 作業ディレクトリは `$RAG_DATA_DIR/tmp/user-jobs/<id>/` の 1 つにした (前は conversions と upscale の 2 つ)。
- 種類は仕事 (`Work`) だけを持つ。
  - `conversion::Conversion`: メディアの実行枠を待ち、ffmpeg を走らせる。ハードウェアで失敗したら、ソフトウェアでもう 1 回。時間の上限と、走っている間の空き容量の見張り (SE-59) もここにある。
  - `upscale::Upscale`: 機械の GPU のグループを UserJob で持ち、realesrgan を走らせる。失敗したらタイルを小さくして、最後に CPU で。モデルは自分のプロセスグループで動かし、取り消しで止めて待つ。全体の並列数 (`AI_IMAGE_UPSCALE_MAX_WORKERS`) は GPU のグループの持ち主が 1 人であることに含まれるので消した。
- 開始は `start_job` の 1 つにし、API とチャットが同じものを呼ぶ。中で確かめることは次のとおり。
  - 種類のスイッチ。
  - 元のファイルが見えるか。見えなければ 404。
  - 種類が読む形式か (変換は `media_types::conversion_media_type_at`、高解像度化は `upscale_in` の行)。
  - 変換先が受け付けられるか。
  - 保存先のフォルダに書き込めるか。
- 出力の名前は次のとおり。どちらも、名前がふさがっていれば入れるときに空いている名前になる。
  - 変換: `{stem}.{fmt}`。
  - 高解像度化: `{stem}__upscaled-{model}.png` (`upscale_output_name`、乱数は付けない)。

### API (`api/jobs.rs`)

- `/api/fs/jobs` の 1 組にした。
  - `POST /jobs`: 開始。`kind` が conversion か upscale で、元は `source_uuid` で指す。
  - `GET /jobs`: 呼び手のジョブ。
  - `GET /jobs/:id`。
  - `DELETE /jobs/:id`: 取り消し、204。
  - `GET /jobs/:id/download`: 型は名前から決める。ヘッダは SR-55 の関数で作る。
  - `GET /jobs/capabilities`: 種類ごとに受け付けるもの。スイッチが off の種類は `null`。
  - `GET /jobs/events`: 呼び手のジョブの変化。最初と、遅れた後に `{"snapshot": [...]}`、そのあとは変化ごとに `{"job": ...}`。
- `/api/fs/convert*` と `/api/fs/ai/image-upscale*` の 11 ルートを消した。変換の、管理者だけがサーバーのパスを元に指定できた分岐も消した。
- 型 (`UserJob`・`JobKind`・`JobState`) は ts-rs で `userJobs.generated.ts` を作る。

### チャット

- 承認の後の実行 (`execute_ffmpeg_operation`・`execute_image_upscale_operation`) は `start_job` を呼ぶ。
- 結果は、どちらの種類も `jobs` の配列で返す (`job_id`・`kind`・`source`・`output_name`・`save_to_storage`)。`image_upscale_jobs` と、状態やダウンロードの URL の欄は消した。
- カードが追うジョブは、最初のジョブの `job_id`。
- 名前を作る関数と変換先の正規化は、枠組みのものを使う。

### フロント

- service は `UserJobService.ts`、provider は `UserJobsProvider`・`useUserJobs` の 1 つにした。
  - 開始 (`start`)。チャットが始めたジョブを追う (`track`)。取り消し、全部の取り消し、終わったものの片付け、保存の知らせ。
  - 走っているジョブがある間だけ、イベントの流れを 1 本開く。つなぎ直しは共通の `useReconnectingEventSource`。
  - スナップショットにない、走っているはずのジョブは「サーバーにこのジョブがありません」で終える (PA-245)。
  - 答えが返る前に届いた知らせも捨てない。
  - ダウンロード用のジョブは 1 回だけダウンロードする。開き直した会話のジョブはダウンロードしない。
- 転送のウィジェットは 1 つの行の形で、アップロード・削除・ジョブを並べる。
- チャットのカードは `useJobRows` の 1 つで、変換と高解像度化の両方の行を出す (PA-287 の「終わったものを覚える」と「開き直した会話のジョブを 1 回だけ聞く」)。
- 変換と高解像度化のダイアログは `start` と `/jobs/capabilities` を使う。
- 消したもの: `ConversionService.ts`・`ImageUpscaleService.ts`・2 つの context と provider・`useConversionJobRows`。

### アイドルの要求 (AR-51)

- 設定 `ai_index_require_idle` と `ai_index_idle_grace_seconds`、写真のインデックスの `index_block_reason` を消した。変換をインデックスより先にするのは、調停役のメディアの実行枠の優先度 (変換 > サムネイル > プレビュー > インデックス) が受け持つ。RAG のインデックスも同じ枠を通る。
- 設定の表 (`async-setup.sh`) と `docs/settings-reference.toml` から、`AI_INDEX_REQUIRE_IDLE`・`AI_INDEX_IDLE_GRACE_SECONDS`・`AI_IMAGE_UPSCALE_MAX_WORKERS`・`AI_IMAGE_UPSCALE_JOB_RETENTION_SECONDS` を消した。保持は 1 日に揃えた。

## 確かめたこと

- 全体の試験 (Rust 1549 件、フロント 1815 件)・clippy・tsc・eslint が通った。足したり移したりした試験は次のとおり。
  - バックエンド:
    - 上限は利用者ごとと全体で数え、種類によらない。断ったものは数えず、取り消すと空く。
    - 空き容量の予約はジョブが終わるまで続き、終わると戻る。
    - 取り消すと ffmpeg が止まり、作業ディレクトリが消える。
    - 失敗は始めた人の行になる。
    - 出力は書き込めるフォルダにだけ入り、ジョブはサーバーのパスを名指さない。他の利用者には見えず、管理者には見える。
    - 変化は持ち主付きの知らせになる。1 日を過ぎたものは掃除される。
    - 要求は `kind` で分かれる。容量の床で 507、見えない元は 404。
    - 変換と高解像度化の仕事の試験 (SE-40・SE-59・SD-18・SD-19・SR-5・SR-43・SR-44・PA-102) は、仕事の側に移した。
  - フロント:
    - provider は 1 本の流れでジョブを追い、何も走っていなければ閉じる。
    - スナップショットにないジョブは gone になる。開始の答えの前の知らせを捨てない。
    - ダウンロードは 1 回だけで、開き直したジョブはダウンロードしない。
    - チャットの行は、終わったものを覚え、開き直した会話のジョブを 1 回だけ聞く。
  - フロントの試験 `serverThumbnailExtensions.test.ts` は、J7 で形の変わった `media_types.rs` を読めずに落ちていた (J7 ではフロントの試験を回していなかった)。表の行と `SHARED` を読むように直した。
- dev に入れて確かめた。
  - `GET /jobs/capabilities`: 変換の拡張子は 177 種で、`.ts` は含まない。高解像度化のモデルは 6 つ。
  - MPEG-TS の `j7-clip.ts` を mp4 へ変換した (ダウンロード用)。
    - イベントの流れに、スナップショットのあと待ち・実行・完了が届いた。
    - ダウンロードは `video/mp4` と `filename*=` のヘッダで返った。中身は 3 秒の mp4 だった。
  - `j6-img2.jpg` を高解像度化した (保存)。
    - 「upscaling (tile 128, auto)」から「saving output」を経て完了した。
    - フォルダに `j6-img2__upscaled-swin2sr-lightweight-x2-64.png` が入り、開始と作成の行が出た。
  - TypeScript の `j7-code.ts` の変換は 415 で断った。
  - 2 分の動画の webm への変換を、走っている途中で取り消した。
    - 204 が返り、状態は cancelled になった。
    - ffmpeg は止まり、作業ディレクトリは消えた。
  - 保存する mp3 への変換は、`{"job": ...}` のイベントで完了と `output_uuid` まで届いた。
- 実際の画面 (ダイアログからの開始・ウィジェットの表示) は、ブラウザでは確かめていない。チャットの承認からの開始も、dev では動かしていない (`start_job` は API と同じ関数)。
