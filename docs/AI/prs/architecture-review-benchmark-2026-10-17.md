# マウントのベンチマークを予約フォルダと管理者の操作にした (段 S16b、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 S16 (AR-23)。

マウント (FUSE) のベンチマークは、起動するたびに走っていた。128 MB のファイルを、利用者に見えるマウントの直下に `.noscan_benchmark_<uuid>` の名で書いていた。裏の処理からは、この名前の接頭辞で外していた。接頭辞を見る所は FUSE の書き込みの後始末と RAG の 3 か所で、サムネイル・写真・メディアのワーカーは見ていなかった。

## 変えたこと

- 予約フォルダ: `FileOps::benchmark_folder` が、root の 0700 で ACL の無いフォルダを `/` に作る。名前は `.rag-benchmark` で、ほかのものが持っていれば `-2` などを付ける。どのフォルダかは inode で決め、その ino を system_kv (`fuse_benchmark_folder`) に持つ。名前を変えても同じフォルダである。作れるのは管理者だけ。
- 知らせの抑止: `common::event::EventBus` を足した。FileOps のファイルのイベントは全部これを通る (`FileOps::announce`)。木の読み手の知らせ (`TreeStore::announce_visibility_to`) も同じバスを通る。バスは、予約フォルダの中で起きたことと、フォルダ自身の AclUpdated を流さない。フォルダの読み手の集合は、ファイルが出入りするたびに変わる。この知らせを受けた処理は、フォルダの中を歩く。最初の版はストアの知らせを通していなかった。そのため dev で RAG の repath が 1 件走ったので、この形にした。フォルダの中と外の間の移動は、移動として知らせる。
- 接頭辞の判定 (`.noscan_benchmark`) は、FUSE の書き込みの後始末と RAG の 3 か所から消した。使われていなかった `VirtualFS::send_event` と、そのための送り口も消した。
- 計測: `storage::benchmarks::measure_mount(folder)` は数値を返すだけの関数になった。始めに、前の回が残したファイルを消す。`Benchmarks` はプールの数値だけを持つ。
- 起動時の計測をやめた。`POST /api/fs/system/fuse-benchmark` (管理者だけ) がその場で測り、結果を時刻と一緒に system_kv (`fuse_benchmark`) に置く。同時に 2 つは走らせない (409)。マウントが無ければ 503。`/system/stats` の `fuse_performance` はこの値を読むので、再起動しても残る。
- ダッシュボード: FUSE の欄を `FusePerformancePanel` に出した。スタイルも部品の隣の CSS Modules に移した。まだ測っていなければそう書き、「測る」を出す。測った後は、数値・ディスクとの差・測った時刻と「測り直す」を出す。
- 試験の `test_state` のマウントポイントを、ありえないパスにした。dev のコンテナで試験を流すと、本物の `/mnt/rag` を「上がっているマウント」と見ていた。

## 確かめたこと

- 試験:
  - フォルダは root の 0700 で ACL が無く、利用者には見えない。管理者でない者は作れない。2 回目は同じフォルダを返し、名前を変えても inode で同じフォルダを返す
  - フォルダの中でファイルを作って書いて消しても、バスには何も流れない (ストアの読み手の知らせも)
  - 測る API は、管理者でなければ 403、マウントが無ければ 503
  - ダッシュボードの部品: 未計測なら「測る」、押すと POST して値を渡す、失敗を出す、測った後の表示
  全体の試験 (Rust 1512 件、フロント 1821 件)・clippy・tsc・eslint が通った。
- dev:
  - 測ると、約 2 秒で数値と時刻が返った
  - `/.rag-benchmark` は uid 0・gid 0・0700 で、ino が system_kv にあった
  - 測った後、フォルダは空だった
  - 監査の行は mount の create・write・delete だけで、RAG の repath は無かった
  - 待ち行列にフォルダを指すタスクは無かった
  - `/system/stats` に値が出た
  - 同時の 2 回目は 409
