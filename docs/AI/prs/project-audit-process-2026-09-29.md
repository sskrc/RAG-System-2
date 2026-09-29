# 監査 段 10: プロセスを止めない (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 10。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

段 10 の前の基準として、remaining.md 4 の unlink ループを測って remaining.md に書いた (p99 6 ms 前後、writer の待ちの p99 2 ms 以下。共有 dev なので写真の全再索引は重ねていない)。段 10 の後にもう一度測る。

## PA-28 (high)・PA-131 (low): fs バックエンドの下で FUSE からファイルを作るとプロセスごと落ち、mknod のファイルは開けない

- PA-28: create と mknod は保存と link の直後に `get_inode(ino).unwrap().unwrap()` で読み直していた。LocalFS (backend_type `fs`、設定画面でバックエンドを足すときの既定) の `next_inode` は常に 0 を返し、save_inode / link_child は実ファイルを作らないので、読み直しが None になって panic した。FUSE のセッションはメインスレッドで動いていて catch_unwind が無いので、API サーバーごと落ちた。
- PA-131: mknod で作った通常ファイルは blob もインラインパターンも持たず、どう開いても ENOENT だった。

| 何を変えたか | どこ |
| --- | --- |
| 読み直しを `read_back_created` にし、無い・読めないときはログを残して EIO を返す。VirtualFS の本番コードの unwrap はこの 2 つだけだった (残る expect は起動時の監査スレッドの spawn だけ) | `vfs/file.rs` |
| LocalFS の `next_inode` は 0 ではなくエラーを返す (ino はパスのハッシュで、ファイルができるまで決まらない)。fs バックエンドの下の FUSE の create / mknod / symlink / mkdir は、何かを保存する前に EIO になる。前は save_inode が無いファイルの親のパスに mode を当てにいっていた | `storage/local_fs_backend.rs` |
| mknod の通常ファイルは create と同じく `inline_pattern = Some(0)` (空) で始める | `vfs/file.rs` |

fs バックエンドに FUSE からの作成の経路を持たせる本対応 (パスで作ってから登録する) はしていない。今は「落ちずに断る」まで。

### 確認

- `cargo test --lib` 658 件 (足したもの 1 件: LocalFS は ino での作成を最初に断る)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE の `/_pa131/node` を `os.mknod(…, S_IFREG)` で作ると、stat は 0 バイト、読むと空、書いて読み直すと `hello`。確かめたあとフォルダは消した。dev には fs バックエンドが無いので、PA-28 の EIO は単体テストだけで見ている。

## PA-12 (high): SQLite のプレビューで止まらないビューを読ませると、tokio のワーカーが永久に止まる

プレビューの 2 つのハンドラは、async の中で rusqlite を同期のまま走らせ、時間の上限も中断も無かった。テーブル名は自由に指定でき、ビューの名前も通った。止まらない再帰 CTE のビューを入れたファイルを読ませると、`SELECT * FROM "v" LIMIT 100` が 1 行も返さずに回り続け、ワーカーを 1 本占有した。共有リンクがあれば未認証でも何度でも叩け、コア数ぶんで API 全体が止まった。

| 何を変えたか | どこ |
| --- | --- |
| `with_user_database`: 利用者のファイルを開いて問い合わせるのは spawn_blocking の中で、2 秒 (`USER_DATABASE_BUDGET`) で `InterruptHandle::interrupt` をかける。中断は 422 (「時間がかかりすぎたので止めた」)。rusqlite に hooks の feature を入れていないので、progress_handler ではなく interrupt にした | `api/db.rs` |
| 読むのは `sqlite_master` の `type='table'` の名前 (`table_names`) だけで、それ以外 (ビュー) は 404。一覧も同じ関数 | `api/db.rs` |
| 行の読み取りは、途中の行のエラー (中断を含む) を捨てずに返す。前は `filter_map(ok)` で、途中までの行を表の全部のように返していた | `api/db.rs` |

共有リンクの経路 (shares.rs) は同じハンドラを呼ぶので、そのまま効く。

### 確認

- `cargo test --lib` 659 件 (足したもの 1 件: 一覧は表だけ、表は読める、ビューは 404、止まらない CTE は 2 秒で 422)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE の `/_pa12/v.sqlite` (表 t と、監査に書かれた止まらないビュー v) に対して、一覧は `{"tables":["t"]}` (0.03 秒)、t は 2 行 (0.00 秒)、v は 404 (0.00 秒)。確かめたあとフォルダは消した。
