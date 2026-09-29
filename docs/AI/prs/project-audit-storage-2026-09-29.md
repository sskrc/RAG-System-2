# 監査 段 8: 上書きと削除でデータを失わない (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 8。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-77 (medium)・PA-30 (high)・PA-45 (medium): blob の取り込みが fsync せずにコミットし、上書きがその場で切り詰めて書く

- PA-77: `import_file` は `fs::copy` で blob を作ったあと fsync もディレクトリの fsync もせずに inode をコミットし、アップロードのハンドラは直後に (fsync 済みの) 一時ファイルを消していた。落ちると、inode があるのに中身がディスクに無い。
- PA-30: `replace_file_contents` (WebDAV の PUT・エディタの保存・WOPI の PutFile・共同編集・AI の編集が全部通る) は、既存の blob を `fs::write` (O_TRUNC) でその場で書き直していた。途中で ENOSPC や kill になると元の内容はもう切り詰められていて、壊れた blob が残る。ミラーでは壊れた方の mtime が新しいので、rebuild の巡回がそれを健全なミラーの上にコピーして両方壊れる。書いている最中に読んだ人には、切り詰め途中の内容が見えた。
- PA-45: WebDAV の PUT の上書きは PA-30 の経路そのもの。

| 何を変えたか | どこ |
| --- | --- |
| `durable_copy` (コピー → ファイルの fsync → 親ディレクトリの fsync)、`replace_all` (mirror ごとに隣の一時ファイルへ書いて fsync し、全部書けてから rename、最後にディレクトリを fsync。書く途中で失敗すれば一時ファイルを消して元は全部そのまま)、`replace_user_file` (1 ファイルを mode と所有者を保って同じように置き換える。ほかにハードリンクがあれば、rename では他の名前が古い中身に残るので、その場で書いて fsync) | `storage/durable.rs` (新設) |
| object storage の `import_file` は `durable_copy`、`replace_file_contents` は `replace_all` | `storage/object_storage_backend.rs` |
| local FS の `import_file` は `durable_copy`。`replace_file_contents` を上書きして `replace_user_file` にした (今までは trait の既定の O_TRUNC) | `storage/local_fs_backend.rs` |
| rebuild の mirror の修復も、一時ファイルを fsync してから rename し、ディレクトリも fsync する | `workers/rebuild_worker.rs` |

方針からの変更: 方針は「新しい uuid の blob に書いて inode の file_uuid を差し替える」だったが、uuid は変えずに同じ名前へ rename する形にした。file_uuid は、URL・共有リンク・RAG と写真の索引・派生物のキャッシュ・共同編集のセッションが指すファイルの身元なので、保存のたびに変えると全部がずれる。rename なら中身の差し替えは原子的で、開いたまま読んでいる人は古い中身を最後まで読める (POSIX の置き換えと同じ)。

残るもの: Google Drive のバックエンドは trait の既定 (手元のキャッシュに O_TRUNC で書き、sync で全体をアップロード) のまま。リモートは全体のアップロードが成功したときだけ置き換わるので、書く途中の失敗でリモートは壊れないが、手元のキャッシュが切れたまま残ることはある (実機では確かめていない)。

### 確認

- `cargo test --lib` 623 件 (足したもの 6 件: mirror 2 つが両方新しい内容になり一時ファイルが残らない・2 つ目が書けないと 1 つ目も元のまま・開いて読んでいる人は古い中身を最後まで読める・利用者のファイルは mode を保ち、ハードリンクがあればもう一方の名前にも新しい内容が出る・durable_copy はコピーする / object storage の置き換えは両方の mirror を書き換え、uuid はそのまま、size が変わり、プールに一時ファイルが残らない)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa30/doc.txt` を作り、`PUT /dav/_pa30/doc.txt` で上書き。204・blob_id は変わらず・size 14・FUSE から新しい内容が読め・blob の隣に一時ファイルは無い。確かめたあとフォルダは消した。
