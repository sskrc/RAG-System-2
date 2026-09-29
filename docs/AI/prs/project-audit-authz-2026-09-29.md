# 監査 段 6: ファイル操作の認可を 1 か所にまとめる (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/open/project-audit-fixes-remaining-2026-09-28.md) の段 6。
調査: [project-audit-2026-09-25.md](../research/open/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

## PA-8 (high): ディレクトリの再帰削除で配下の権限を確認せず、他のユーザーの非公開フォルダを消せる

Web の削除は「親に書き込めるか」しか見ず、対象が見えるかも、sticky bit も、配下のディレクトリへの書き込み権も見ていなかった。FUSE では EACCES になる操作が、API からは通った (inode 番号は連番なので、見えないディレクトリも番号で指せる)。

| 何を変えたか | どこ |
| --- | --- |
| 共通部品 `authorize_unlink(state, parent, target, uid, with_contents)`。対象が見える (見えなければ 404)・親の Write・sticky な親 (1777) なら親か対象の所有者か管理者・`with_contents` なら配下のディレクトリごとに同じこと (Write と sticky) と、配下の全部が見えることを、消す前に全部確かめる。FUSE の unlink / rmdir と同じ規則 | `api/util.rs` |
| 入口: Web の削除 (`delete_file`)・mkdir の上書き (`create_directory` の overwrite)・アップロードの上書き (`delete_existing_if_needed`。通常・分割の完了・公開共有のアップロード。公開共有は共有の作成者として)・WebDAV の DELETE と COPY / MOVE の上書き・AI チャットの削除 (対象自身の Write しか見ていなかった) | `api/files.rs`、`api/upload.rs`、`api/shares.rs`、`api/webdav.rs`、`ai_chat/operations.rs` |

移動・改名 (rename / batch_move / AI の移動) は PA-42・PA-307、FUSE の親の Execute は PA-67 で、同じ部品を使う。

### 確認

- `cargo test --lib` 591 件 (足したもの 3 件: 共用フォルダの中の他人の非公開フォルダは消せず (404)、持ち主は消せる・sticky なディレクトリでは親か対象の所有者か root だけ・自分のフォルダでも見えない他人のファイルが入っていれば中身ごとは消せず、移動・改名 (中身を見ない) はできる)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa8/sub/a.txt` を作り、`DELETE /api/fs/fs/files/<ino>` で 200、中身ごと消えた (今までの削除が壊れていないこと)。無認証の dev は操作者が管理者なので、断る側は単体テストで見ている。

## PA-42 (medium)・PA-307 (medium): 移動・改名が、元の親ディレクトリの書き込み権限と sticky bit を確認しない

Web の rename と batch_move、AI チャットの移動は、対象自身の Write (と移動先) しか見ていなかった。元の親に書き込めないユーザーでも、ファイルに Write を渡されていれば、そのフォルダから持ち出せた。

| 何を変えたか | どこ |
| --- | --- |
| rename は、対象ではなく親への `authorize_unlink(parent, target, uid, false)` (親の Write と sticky、対象が見えること) を求める。移動と同じく中身は見ない | `api/files.rs` の `rename_file` |
| batch_move は項目ごとに、元の親への `authorize_unlink` を通らなければ飛ばす (今までどおり、飛ばした分は `moved_count` に入らない) | `api/files.rs` の `batch_move_files` |
| AI チャットの移動も同じ | `ai_chat/operations.rs` の `execute_move_file` |

### 確認

- `cargo test --lib` 594 件 (足したもの 2 件: 1001 のフォルダ (1002 は読めるが書けない) の中の、1002 に Write を渡したファイルを、1002 は改名できず (403) 持ち出せない (moved_count 0)。持ち主の 1001 は改名できる)。clippy 0 件。
