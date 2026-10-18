# 共有フォルダのアップロードを、利用者と同じジョブと分割の送信にした (段 C2、2026-10-18)

方針: [frontend-structure-followups-2026-10-15.md](../plan/done/frontend-structure-followups-2026-10-15.md) の段 C2 (AR-84 の一部)。前の段: `shared-view-explorer-rules-2026-10-18.md` (C1)。

共有フォルダの訪問者のアップロード (`pages/SharedView.tsx`) は、ファイルごとに 1 回の multipart の送信だった。

- 進みも取り消しも無く、送っている間は書き込みの操作が止まった。
- 1 回の送信の上限 (`BODY_LIMIT_FILE`、1 GiB) を超えるファイルは送れなかった。利用者の側は 100 MB を超えると分割の送信 (init・chunk・finish) にするが、公開の経路に分割の送信は無かった。
- 同じ名前があると、上書きするかを聞かずに失敗に数え、最後に `alert` で一覧を出した。
- 共有のページは `FileUploadProvider` (`PrivateAppShell` の中) の外にあった。

## 変えたこと

### バックエンド

- **分割の送信のセッションに持ち主を持たせた** (`api/upload.rs` の `SessionOwner`)。利用者 (`User { uid }`) か、共有のリンクを持つ人 (`Share { token }`) で、同じ持ち主からしか chunk・finish・取り消しを受けない (ほかの持ち主のセッションは 404)。セッションの記録 (`session.json`) から、使っていなかった `parent_id` を消した。
- **共有の経路**: `POST /api/v1/public/shares/:token/upload/init`・`upload/chunk/:upload_id?index=`・`upload/finish/:upload_id`・`upload/abort/:upload_id`。
  - どの要求も、本文を読む前に共有を確かめ直す (共有がある・期限内・パスワードの cookie・`allow_write`)。init と finish は書き込むフォルダも確かめ (`ensure_share_writable_dir`)、finish の名前は 1 つの部品の名前に限る。finish はフォルダを解決し直す (chunk に時間がかかっても、共有とフォルダの今の状態で入れる。SD-10・SE-35)。
  - chunk の本文の上限は利用者の chunk と同じ (経路の上限 64 MiB、ハンドラが `chunk_body_limit` で抑える)。cross-site の変更の拒否と重い読み込みの門は、公開の経路のほかの要求と同じに掛かる。
- **共有の枠 (SC-40・SD-50)**: セッションは、開いたときに共有のファイル 1 つ分を取る (枠が無ければ 507、セッションの数もファイルの枠で抑えられる)。chunk はバイトだけを取る予約 (`ShareReservation::bytes_only`) で、届くにつれて 16 MiB ずつ取り、書き終えたら実際の大きさに戻してセッションが持つ。同じ番号の chunk を送り直すと、前の chunk の分を返す。
  - finish が入れば、ファイルが使った分を持ち続け、ファイルに使わなかった chunk (数を超えた番号) の分を返す。
  - finish の失敗・取り消し・期限切れでは、ファイル 1 つとすべての chunk の分を返す。期限切れのセッションを消す巡回 (`upload-cleanup`) は共有の枠の記録を受け取り、共有のセッションの分を返してから消す。
- 利用者の側にも `POST /api/fs/fs/upload/abort/:upload_id` を足した。取り消したセッションは、期限 (既定 24 時間) を待たずに消える。

### フロント

- `FileUploadProvider` の `handleUpload` は、行き先 (`UploadDestination`) を受ける: 利用者のフォルダ (`{ kind: 'folder', ino }`) か、共有のフォルダ (`{ kind: 'share', token, folderUuid }`)。経路と本文は行き先ごとの表 (`transportFor`) の 1 つで、1 回の送信と分割の送信の流れ (進み・取り消し・名前の衝突を聞く) は同じ。分割の送信が chunk の途中で取り消されたか失敗したら、セッションを取り消す。
- 共有のページは、自分の `FileUploadProvider` の中で描く。右下にアップロードのジョブ (`UploadJobMonitor`) を出し、同じ名前があると衝突の確認 (`ConflictModal`) を出す。終わったら、まだ同じフォルダを開いていれば読み直す。`alert` とその文言を消した。
- ジョブの右下の部品 (`JobMonitoringWidget`) は、行を受けて描くだけにした。行を作るのは持ち主で、サインインした画面はアップロードと利用者のジョブ (`AppJobMonitor`)、共有のページはアップロードだけ (`UploadJobMonitor`) を渡す。行の形と、アップロードから行を作る関数は `components/jobRows.ts`。

## 残したもの

- 共有はフォルダのアップロード (ファイルの相対パス) を受けない。共有の `path` は書き込むフォルダの意味で、ファイルの相対パスと違う。共有のページのフォルダの入力からは、ファイルだけが送られる (前と同じ)。
- AR-84 のほかの一覧の操作 (ドラッグ&ドロップ、新規フォルダ、名前の変更、削除、選択分の ZIP、タッチの複数選択とスワイプ) は、共有のページが自前で持ったまま。

## 確かめたこと

- clippy・バックエンドの試験が通った。試験を 2 つ足した。
  - `a_share_takes_a_file_in_chunks_and_counts_it_once`: 読み取りだけの共有は開けない、chunk の送り直しは 1 回に数える、ほかの共有と利用者のセッションには届かない、finish で入って枠はファイルの分だけ残る、取り消しと finish の失敗 (名前がある) は全部を返す、ファイルの枠が無ければ開けない。
  - `an_expired_share_session_gives_back_what_it_held`: 期限切れの巡回が共有のセッションの分を返す。
- tsc・eslint・vitest が通った。`FileUploadProvider.test.tsx` を足した: 共有の小さいファイルは 1 回の送信で `parent_uuid`、大きいファイルは共有の経路のセッション、利用者のフォルダは利用者の経路、chunk の失敗でセッションを取り消す。
- 画面の台本 (e2e) に `shared-upload` (エクスプローラ) を足した: 共有のページでファイルを選ぶと、同じ名前の確認が出て、「置換する」で `overwrite` を付けて送り直し、右下にジョブが出て、フォルダを読み直す。前の版では落ちる。
- 画面の台本 (e2e) の 4 系統 45 件が通った (エクスプローラ 20・チャット 10・写真 9・プレビュー 6)。
- 画面の比較 (e2e、ビューアを含む 255 場面、段 E2 と合わせた版) で、前の版との差は撮るたびに向きの変わる 1 場面 (顔のメニューの 0.02 px) だけだった。右下のジョブの部品の場面 (`misc-jobs`) も同じ。`setup` と `vwc-cad` の 2 場面は、前の版でも今の版でも撮れなかった (模擬の API のずれ)。
