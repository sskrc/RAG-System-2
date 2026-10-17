# 起動の組み立てを app の 1 か所にし、API と全部のワーカーを監督する (段 H8、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 H8 (AR-6)。前の段: `architecture-review-api-files-2026-10-17.md`。

起動の組み立てが `main.rs` と `api::start_api_server` の 2 か所に分かれていた。

- `main.rs` は 58 行の `let x = y.clone()` のあと、ワーカー 10 本を位置引数で起動していた。
- `start_api_server` は検索のインデックス・起動時の走査・地名の埋め戻し・共同編集の監視・掃除などを起動していた。どちらに置くかの基準は「ApiState が要るか」で、責務ではなかった。
- 監督するのは API だけで (PA-253)、ワーカーの JoinHandle は捨てられていた。ワーカーが落ちても、プロセスは「API だけ生きている」形で動き続けた。
- 起動時の掃除はワーカーごとに散らばっていた。値が固定の `db_type = "sqlite"` が API と画面を通り、`root_mount_count` は 2 つあった。

## 変えたこと

- 層に `app` を足した (一番上)。`main` は「設定を読む → 要るならセットアップの画面 → マウントポイント → `app::start` → FUSE」だけになった。
  - `app::build`: 設定から、メタデータの DB の上のストア・プール・`FileOps`・タスクキュー・ジョブのマネージャ・HTTP クライアント・キューを 1 回だけ作り、`AppContext` と、その上の `ApiState` (`ApiState::new`) にする。
  - `app::startup`: 前の実行が残したものの掃除を 1 か所にした。
    - 配信の前: 名前の無い inode、ストリーム中だったチャットのターン、チャットの検索の埋め戻し、可視性の照合、Cookie の安全の警告。
    - ワーカーの前: 変換・高解像度化・写真の索引・チャットの作業ディレクトリ、書きかけの派生物、コンバータの作業場と cgroup、run_code のコンテナ、media_jobs の門。
    - ワーカーは起動のときに自分の作業ディレクトリを消さない。
  - `app::supervisor`: `WorkerSpec { name, kind, start }` の表から起動して見張る。
    - `Restartable`: 終わるか panic すると、1 秒から倍々で最大 1 分待って起動し直す (5 分以上動いたら待ちを戻す)。
    - `Critical` (API): 終わるとプロセスを終え、systemd が起動し直す。
    - `Once`: 起動時の走査・ベンチマーク・ネイティブのバイナリの下調べ。
  - `app::workers`: 表そのもの。ワーカーを 1 本足すのは表の 1 行になった。
- ワーカーの起動関数は `Arc<AppContext>` を受け、要るものを自分で取り出す。イベントの購読は起動のたびにする (起動し直しても購読がある)。
  - 1 本のワーカーだけが読むキュー (写真の検索のインデックス、似た写真) の受け手は `SharedReceiver` (`Arc<Mutex<Receiver>>`) にした。起動し直したワーカーが同じキューを読む。
  - 自分で裏のタスクを起こしていたもの (ミラーの同期と見回り、変換・高解像度化の掃除、地名の埋め戻し、共同編集の監視) は、起こさずに回る async fn にして表に載せた。ミラーは同期と見回りの 2 本に分けた。
- `db_type` を API (`/system/stats` の `config`) と `ApiState` から消し、ダッシュボードの「コア DB」(いつも SQLITE) の欄と訳語も消した。`root_mount_count` は `BackendConfig::root_mounts` の 1 つにした。`start_api_server`・`ServerDeps` は無くなり、API は `api::serve(state, port)` で配信するだけになった。

## 確かめたこと

- 試験: 監督の試験 (panic するワーカーは待ちを挟んで起動し直し、critical の終わりで run が終わる、時計を止めて)、全体の試験 (Rust 1518 件、フロント 1819 件)・clippy・tsc・eslint が通った。AI のクライアントの番人は、クライアントを作る所を `app/build.rs` に直した。
- dev:
  - 起動のログに、全部のワーカー (イベントの追従 6 本・キュー 3 本・見回り 5 本) の開始と、API の待ち受け・FUSE のマウントが出た。
  - 画像を上げると、サムネイル (webp)・写真の行・rich metadata が作られた。`/system/stats` の `config` は `mount_point` だけになった。
