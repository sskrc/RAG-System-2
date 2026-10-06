# 監査 段 8: 上書きと削除でデータを失わない (2026-09-29)

方針: [project-audit-fixes-remaining-2026-09-28.md](../plan/done/project-audit-fixes-remaining-2026-09-28.md) の段 8。
調査: [project-audit-2026-09-25.md](../research/done/project-audit-2026-09-25.md) (直した項目は本文から消した)。1 件ずつコミットし、ここに追記する。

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

## PA-44 (medium): 上書きのアップロードが、新しい内容を取り込む前に既存のものを消す

通常のアップロード・分割アップロードの完了・公開共有のアップロードは、`delete_existing_if_needed` (中身ごと消す) を、受信・結合・取り込みより先に呼んでいた。結合か取り込みが失敗すると元のファイルはもう無く、一時ディレクトリも消えるので、新旧どちらも残らなかった。

| 何を変えたか | どこ |
| --- | --- |
| `plan_upload_target`: 受信の前に、名前が空いているか、上書きなら削除と同じ確認 (PA-8 の `authorize_unlink`) をして `UploadTarget` を決める (上書きでなければ 409)。上書きのときは、同じフォルダの隠れた仮の名前 `.upload-<uuid>` に取り込む (元の名前から作らないのは、長い名前に付け足すと local のバックエンドの 255 バイトを越えうるから) | `api/upload.rs` |
| `commit_upload_target`: 取り込めたあとで、いまその名前にあるものを消し (計画のときと別のものに変わっていれば確認し直す)、仮の名前を本当の名前に付け替えて、付け替えた inode を返す。付け替えに失敗しても、アップロードは仮の名前で残る | `api/upload.rs` |
| 3 つの入口 (通常・分割・公開共有) をこの順にした | `api/upload.rs`、`api/shares.rs` |
| テスト用に、実際のプールに blob を書く `test_state_with_pool` | `api/test_support.rs` |

上書きの結果は今までどおり新しい inode (古いものは消える) で、中身を差し替えるだけの保存 (PA-30) とは別。

### 確認

- `cargo test --lib` 624 件 (足したもの 1 件: 上書きで取り込みが失敗しても元のファイルはその名前のまま中身もそのまま・成功すると同じ名前が新しい inode になり、仮の名前は残らず、古い inode は消える・上書きでなければ 409)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で作った `/_pa44/doc.txt` に `POST /api/fs/fs/upload` (overwrite=true) で上書き: 201・フォルダには `doc.txt` だけ・中身は新しいもの・inode は新しい。overwrite なしでは 409。確かめたあとフォルダは消した。

## PA-80 (medium): WOPI に更新の競合の検出が無く、Collabora の保存が他の経路からの変更を黙って上書きする

CheckFileInfo は `LastModifiedTime` を返さず、PutFile は `X-COOL-WOPI-Timestamp` を見ずに必ず置き換えていた。Collabora で開いている間にエディタ・WebDAV・SMB・別の Collabora で保存された変更は、次の自動保存で黙って消えた。

| 何を変えたか | どこ |
| --- | --- |
| CheckFileInfo に `LastModifiedTime` (inode の mtime、ISO 8601・UTC・ミリ秒) | `api/wopi.rs` |
| PutFile は `X-COOL-WOPI-Timestamp` (旧名 `X-LOOL-WOPI-Timestamp`) をミリ秒で今の mtime と比べ、違えば 409 と `{"COOLStatusCode":1010}` (Collabora が「再読み込みか上書きか」を出す)。ヘッダが無いとき (利用者が上書きを選んだ再送) は通す | `api/wopi.rs` |
| 成功した PutFile は新しい `LastModifiedTime` を返す。返さないと Collabora は古い時刻のまま次の保存を送り、2 回目から必ず 409 になる | `api/wopi.rs` |

### 確認

- `cargo test --lib` 625 件 (足したもの 1 件: CheckFileInfo の時刻なら通る・その後に保存されていれば 409・ヘッダ無しは通る・読めない時刻は競合として扱う・旧名のヘッダも読む)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で作った `/_pa80/doc.txt` に、Collabora と同じ順で WOPI を呼んだ。トークン → CheckFileInfo (LastModifiedTime あり) → その時刻で PutFile 200 → 返った時刻で PutFile 200 → FUSE で追記 → 前の時刻で PutFile 409 (`COOLStatusCode 1010`) で追記は残る → ヘッダ無しの PutFile 200。確かめたあとフォルダは消した。Collabora の画面は開いていない。

## PA-78 (medium): 同じ名前の取り込みが競合すると、inode の行と blob が孤児で残る

`import_file` は名前が空いているかを見てから、ファイル全体をコピーして inode を保存し、最後に名前を付けていた。その間に同じ名前の取り込みが先に名前を取ると、後の方の inode と blob はどこからも辿れずに残った。mkdir と FUSE の create / mknod / symlink も、保存してから名前を付ける 2 段だった (FUSE の側は失敗すると inode を消していたが、落ちればやはり残る)。

| 何を変えたか | どこ |
| --- | --- |
| `MetadataStore::create_linked_inode(inode, parent, name)`: 新しい inode の保存と名前付けを一度に。SQLite は 1 トランザクション (名前の確認もその中)。既定の実装は順に行い、名前付けに失敗したら保存を戻す。object storage と routing は下に渡す | `common/metadata.rs`、`stores/metadata_store_sqlite.rs` (`save_inode_in` / `link_child_in` に中身を分けた)、`storage/object_storage_backend.rs`、`storage/routing_metadata_store.rs` |
| object storage の import_file と create_directory が使う。import_file は失敗したら書いた blob も消す | `storage/object_storage_backend.rs` |
| FUSE の mkdir・symlink・mknod・create が使う。競合で名前が取られていたら EIO ではなく EEXIST | `vfs/dir.rs`、`vfs/link.rs`、`vfs/file.rs` |

方針にあった「起動時に名前の無い inode を掃除する」は、開いたまま消えたファイル (PA-69) と同じ仕組みになるので、PA-69 と一緒にやる。

### 確認

- `cargo test --lib` 626 件 (足したもの 1 件: 新しい inode と名前が一緒に入る・名前が取られていれば失敗し、新しい inode は残らず、元の名前はそのまま)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE の `/_pa78` で create・mkdir・symlink・mkfifo が通り、同じ名前の create・mkdir・symlink は EEXIST。確かめたあとフォルダは消した。

## PA-7 (high): Web からの削除がハードリンクを考えず、別名のファイル本体と名前まで消える

`delete_recursive` は nlink を見ずに `remove_inode_data` (blob を消して inode の行を消す) を呼んでいた。dir_entries は child 側も ON DELETE CASCADE なので、FUSE の `ln` で作った別の場所の名前も本体ごと消えた。FUSE でローカルに `git clone` すると .git/objects がハードリンクされるので、元のリポジトリのフォルダを Web で消すと clone の側のオブジェクトも黙って消えた。削除のほか、mkdir の上書き・アップロードの上書き・WebDAV の DELETE と上書きも同じ関数を通っていた。

| 何を変えたか | どこ |
| --- | --- |
| `delete_name(state, parent, name)` (`delete_recursive` を置き換え): ディレクトリなら中の名前を深い方から先に外し、その名前を外してから、それが最後の名前だったとき (ディレクトリか、dir_entries から数えた nlink が 1) だけページと inode のデータを消す。FUSE の unlink と同じ規則。ほかの名前が残るファイルの FileDeleted には uuid を付けない (中身はまだあるので RAG から消させない) | `api/files.rs` |
| 入口: Web の削除 (`delete_file`)・mkdir の上書き (失敗を黙って捨てず 500 にした)・アップロードの上書き (`commit_upload_target`)・WebDAV の DELETE と COPY / MOVE の上書き・AI チャットの削除。どれも「消してから親の名前を外す」の 2 段だったので、その後半 (`unlink_parent_child` / `remove_parent_child_link`) は要らなくなった | `api/files.rs`、`api/upload.rs`、`api/webdav.rs`、`ai_chat/operations.rs`、`ai_chat/mod.rs` |

この項目は、同じ会話の写しのセッションが書きかけで終わったもの (テスト込み) を引き取り、残りの行と空行を整えて仕上げた。

### 確認

- `cargo test --lib` 627 件 (足したもの 1 件: repo と clone に同じファイルのハードリンクがあるとき、repo を消しても clone の名前と blob は残り、最後の名前を消すと inode と blob も消える)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa7/repo/object` を作って `ln` で `/_pa7/clone/object` を足し (nlink 2)、`DELETE /api/fs/fs/files/<repo の ino>` で 200。repo は消え、clone/object は中身もそのままで nlink 1。確かめたあとフォルダは消した。

## PA-26 (high): ハードリンクの片方を消すと、残っているファイルの写真資産 (アルバム・顔の手動の割り当て) が消える

FUSE の unlink (と PA-7 からの Web の削除) は、ほかの名前が残るときは `FileDeleted { file_uuid: None }` を送る (中身はまだあるという合図)。rag_event_worker と thumbnail_worker は uuid が Some のときだけ掃除するのに、photo_event_worker は一律に Delete(ino) にしていた。photo_assets は ino が鍵なので、残っている名前と共有の資産行が消え、顔・アルバム・類似グループの行もカスケードで消えた。次の起動時のスキャンで新規として作り直されるので、アルバムと手動の顔の作業は戻らなかった。

| 何を変えたか | どこ |
| --- | --- |
| uuid の無い FileDeleted は Upsert にする (残った名前へ virtual_path を付け直す) | `workers/photo_event_worker.rs` |
| Delete を実行する前に inode がまだあるかを見て、あれば Upsert にする (デバウンスの間に名前が戻った場合も) | `workers/photo_event_worker.rs` |
| テスト用に、同じ store をワーカーが取る `Send + Sync` の形でも返す `test_state_for_workers` | `api/test_support.rs` |

### 確認

- `cargo test --lib` 628 件 (足したもの 1 件: もう 1 つの名前が残るあいだの Delete では写真資産が残り、inode が無くなってからの Delete で消える)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で `/_pa26/2024/a.jpg` (benchmarks/OCR.jpg の写し) を作ると資産 2845 ができ、`ln` で `/_pa26/album/a.jpg` を足して元の名前を消すと、資産は消えずにパスが `/_pa26/album/a.jpg` に変わった。最後の名前を消すと資産も消えた。確かめたあとフォルダは消した。

## PA-69 (medium): 開いているファイルを unlink / rename で上書きすると、その後の write と fstat が ENOENT になる

FUSE の unlink と rename の宛先の置き換えは、最後の名前が消えた時点で、開いているハンドルがあるかを見ずに blob と inode の行を消していた。POSIX では、名前を消しても開いている記述子からはファイルを使い続けられる (ログを開いたまま消す、エディタの一時ファイル、`tmpfile()` のやり方)。ここでは次の write と fstat が ENOENT になった。

| 何を変えたか | どこ |
| --- | --- |
| `remove_unnamed_inode(ino)`: そのファイルを開いているハンドルがあれば、inode と blob を消さずに `orphans` に入れる。無ければ今までどおり消す | `vfs/def.rs` |
| `settle_orphan(ino)`: release のたびに呼び、orphan で最後のハンドルが閉じたら消す。orphan の release は FileModified を出さない (もう名前が無い) | `vfs/def.rs`、`vfs/file.rs` |
| 入口: FUSE の unlink と、rename が置き換える宛先 | `vfs/file.rs` |
| 起動時、API と FUSE を始める前に `remove_nameless_inodes`: どの dir_entries からも名前の無い inode (root 以外) を blob ごと消す。orphan のまま落ちたときの残りと、PA-78 の前に作りかけで残った inode の両方 (PA-78 から移した分)。SQLite が一覧を出し、object storage が blob と行を消し、ルーティングが足し合わせる | `common/metadata.rs`、`stores/metadata_store_sqlite.rs`、`storage/object_storage_backend.rs`、`storage/routing_metadata_store.rs`、`main.rs` |
| 写真の削除 (PA-26) の「まだ生きているか」は、inode の行があるかではなく名前が残っているか (`parent_id`) で見る。開いたまま消されたファイルの写真資産は、閉じるのを待たずに消える | `workers/photo_event_worker.rs` |

dev の DB で、名前の無い inode は今 0 件だった (955 件中)。

### 確認

- `cargo test --lib` 630 件 (足したもの 2 件と、1 件を広げた: 開いたまま名前を消したファイルは閉じるまで残り、閉じると消え、誰も開いていないものはすぐ消える / 起動時の掃除は名前の無い inode だけを blob ごと消し、名前のあるものと root は残す / 写真の削除は、開いていて行が残っていても名前が無ければ資産を消す)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE の `/_pa69/scratch.log` を O_RDWR で開いて書き、unlink してからさらに書いた。名前は消え、fstat は 27 バイト、先頭から読むと両方の行が読め、開いている間は inode の行が残り、close のあとは消えた。起動時の掃除は消すものが無く、ログは出なかった。確かめたあとフォルダは消した。

## PA-66 (medium)・PA-10 (high)・PA-111 (low)・PA-112 (low): 上書きの移動・複製が先に宛先を消し、削除の後処理が入口ごとに違う

- PA-66: FUSE の rename は、宛先の名前があると先にそれを消してから `rename_entry` を呼んでいた。複数バックエンドの構成で別のバックエンドへ上書きで動かすと、`rename_entry` が必ず断るので、宛先だけが消えて元は動かず、EIO になった。
- PA-10: WebDAV の MOVE / COPY は、上書き対象が Source を含むか (例: `a/Photos/Photos` を `a/Photos` へ) を見ず、上書き対象を先に消していた。Source ごとツリーが消え、続く移動も失敗して 500 になった。
- PA-111: WebDAV の COPY は、見えない子に当たるとそこで失敗し、作りかけのコピーを残した。
- PA-112: WebDAV の DELETE は、REST の削除がする親のゴースト可視性の再計算をしていなかった。

| 何を変えたか | どこ |
| --- | --- |
| `MetadataStore::can_rename_between(old_parent, new_parent)` (既定は true、ルーティングは同じバックエンドか)。FUSE の rename は宛先を扱う前にこれを見て EXDEV (`mv` はコピーと削除に切り替える)。WebDAV の MOVE は 502 (RFC 4918 の「別のリポジトリ」) | `common/metadata.rs`、`storage/routing_metadata_store.rs`、`vfs/file.rs`、`api/webdav.rs` |
| WebDAV の MOVE / COPY: 上書き対象が Source かその祖先なら 409。古い宛先は同じフォルダの隠れた仮の名前 (`.dav-replaced-<uuid>`) へ退け、移動・複製が成功してから消す。失敗したら (COPY なら作りかけを消してから) 元の名前に戻す | `api/webdav.rs` |
| WebDAV の COPY は見えない子を飛ばす | `api/webdav.rs` |
| 削除の後処理を `files::delete_and_announce` 1 つにした: 名前を外す (`delete_name`。親の無い inode はそのまま消す)・親のゴースト可視性の再計算・ディレクトリの DirectoryDeleted・監査。REST の削除・WebDAV の DELETE・AI チャットの削除が使う (AI チャットの削除にも監査が付いた) | `api/files.rs`、`api/webdav.rs`、`ai_chat/operations.rs`、`ai_chat/mod.rs` |
| テスト用の `test_state_with_pool` は、ApiState の `storage` にも同じプールを入れる (WebDAV の COPY が中身を読めるように) | `api/test_support.rs` |

Web の移動 (`batch_move_files`) は上書きをしない (宛先の名前があれば飛ばす) ので、別のバックエンドへは `rename_entry` が断るだけで失うものが無く、変えていない。

### 確認

- `cargo test --lib` 632 件 (足したもの 2 件: 2 つのバックエンドの間は rename できないと先に分かり、仮想のルートにも入れない / `Photos/Photos` を `Photos` へ上書きの MOVE は 409 で中身は残る・中身の無いファイルの上書きの COPY は失敗し、上書きされるはずのファイルがそのまま残り仮の名前も残らない・成功する上書きの COPY は置き換えて仮の名前を残さない)。clippy 0 件。
- dev の実機 (release ビルドを入れて再起動): FUSE で作った `/_pa10` に対して WebDAV で、`Photos/Photos` を `Photos` へ上書きの MOVE は 409 で `a.jpg` は残る・`source.txt` を `target.txt` へ上書きの COPY は 204 で中身は new、一覧に仮の名前は無い・`Photos` の DELETE は 204。確かめたあとフォルダは消した。複数バックエンドの構成は dev に無いので、EXDEV / 502 は単体テストだけで見ている。

## PA-11 (high)・PA-242 (high、段 15): 同名のアップロードで「上書き」を選んでも効かず、その選択のダイアログもそもそも出ない

- PA-11: サーバーは multipart を先頭から読み、`file` が来た時点で取り込むので、`overwrite` は file より前に来たときしか効かない。Web の通常のアップロードと「新規ファイル」は `overwrite` を file の後ろに付けていたので、上書きを選んでも必ず 409 になり、競合のダイアログが何度でも出た。
- PA-242: その 409 の判定が `err.response?.status` で、apiClient が投げる `ApiError` には `response` が無いので一度も一致せず、上書き / スキップのダイアログは出ないまま「File already exists」のエラーで終わっていた。取り消しの判定も `err.name === 'AbortError'` で、`ApiError` (name は 'ApiError'、kind が 'canceled') と一致せず、取り消したジョブがエラー表示に上書きされた。この 2 つは片方だけ直しても上書きが通らないので、同じコミットにした。

| 何を変えたか | どこ |
| --- | --- |
| `buildUploadForm({ parentId / parentUuid, path, overwrite, file, filename })`: 操作を決めるフィールドを必ず file より前に並べる。通常のアップロード・「新規ファイル」・公開共有のアップロードがこれで組み立てる | `lib/api/uploadForm.ts` (新設)、`contexts/FileUploadProvider.tsx`、`hooks/useFileOperations.ts`、`pages/SharedView.tsx` |
| `errorStatus(err)` (ApiError の status) と `isAbortLike(err)` (ApiError の canceled か AbortError)。アップロードの 409 と、アップロードと削除の取り消しの判定に使う | `lib/api/errors.ts`、`lib/api/index.ts`、`contexts/FileUploadProvider.tsx` |
| サーバー: file の次に parent_id / parent_uuid / path / overwrite が来たら、取り込まずに 400 (`'overwrite' must be sent before 'file'`)。黙って無視していたのをやめた。通常のアップロードと公開共有のアップロード | `api/upload.rs` (`reject_trailing_control_field`)、`api/shares.rs` |

名前が取られているかの確認 (409) は受信の前に行うので、順番を間違えたクライアントが既にある名前に送ると、400 ではなく今までどおり 409 になる (受信前にはまだ後ろのフィールドが見えない)。

### 確認

- `cargo test --lib` 632 件・clippy 0 件。vitest 992 件 (足したもの 3 件: フィールドの順番・与えなかったフィールドは入らない / `errorStatus` は ApiError の status を読み、axios 形の `response` は読まない / `isAbortLike` は canceled の ApiError と AbortError)。tsc 0 件、eslint はエラー 0。
- dev の実機 (release ビルドを入れて再起動、curl): 既にある名前に file の後ろの overwrite で送ると 409 で中身はそのまま・新しい名前に file の後ろの overwrite で送ると 400 で何もできない・overwrite を先に送ると 201 で上書き。
- 実画面 (無認証の dev の Vite を開き、API は CDP で模擬): 同名の `doc.txt` をファイル選択で送ると、1 回目の本体は `parent_id, overwrite(false), file` の順で 409 → 「名前の衝突」のダイアログ (置換する / スキップ / 中止) が出る → 置換する で 2 回目は `parent_id, overwrite(true), file` の順で 201 → 「すべてのタスクが完了しました」。

段 8 はこれで全部済んだ。
