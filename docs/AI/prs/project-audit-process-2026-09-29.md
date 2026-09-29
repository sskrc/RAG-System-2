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
