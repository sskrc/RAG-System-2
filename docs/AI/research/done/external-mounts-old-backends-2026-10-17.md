# 消す前の fs・gdrive バックエンドの挙動 (2026-10-17)

段 S8 の前半 (コミット 862f0f49) で、ホストのディレクトリ (fs) と Google Drive (gdrive) のバックエンドを消した。外部のマウントは、同じ木の中身の出どころ (`ContentSource`) として段 S13・S14 で戻す ([architecture-review-2026-10-16.md](../../plan/done/architecture-review-2026-10-16.md))。この文書は、消す前のコードが何をしていたかの控えである。作り直すときに、安全のための開き方と試験を落とさないために書く。

**済み (2026-10-17)。** ホストのフォルダは段 S13a〜S13e (prs `architecture-review-mounts-2026-10-17.md`)、Google Drive は段 S14a〜S14d (prs `architecture-review-drive-2026-10-17.md`) で戻した。下の安全のための開き方と試験は移した。移さなかったのは Drive の FUSE からの書き込み (PA-74 の書いたハンドルのアップロード、PA-75 の truncate) で、新しい形では FUSE からの Drive のファイルを読むだけにした (書き込みと作成は EROFS)。親をたどる歩み (PA-76・SD-58) は、木が照合したものしか持たないので要らなくなった。マウントの外へ動いた項目は、元のフォルダの照合で木から外れる。

古いコードは git に残っている。

```sh
git show 0ac9151e:apps/backend-rs/src/storage/local_fs_backend.rs
git show 0ac9151e:apps/backend-rs/src/storage/google_drive_backend.rs
git show 0ac9151e:apps/backend-rs/src/storage/routing_metadata_store.rs
git show 0ac9151e:apps/backend-rs/src/storage/backend_access.rs
git show 0ac9151e:apps/backend-rs/src/storage/backend.rs
```

## fs (ホストのディレクトリ)

### 設定と識別

- 設定は name (木の中のマウントの位置)・path (ホストのディレクトリ。正規化する)・owner_uid (既定 0)・owner_gid (既定は owner_uid)・acl (キーは `*` か uid。読めないキーがあると管理者だけ)。
- ino はホストの絶対パスのハッシュ (48 ビット) で、メモリの表にしか無い。再起動で消え、名前を変えると別のファイルになる。uuid は `00000000-...-<ino の 16 進>` の作り物で、Routing は `fs<番号>-<ino:012x>` に振り直していた。

### 安全のための開き方 (残すもの)

- SR-18 `open_beneath`: 根を `O_PATH|O_DIRECTORY` で開き、各段を `openat(O_PATH|O_DIRECTORY|O_NOFOLLOW)`、最後の段も `O_NOFOLLOW`。`..` などの普通でない段は断る。`O_CLOEXEC`。記述子のパスは `/proc/self/fd/N`。
- SC-11・SC-46 `open_regular_beneath`: symlink は ELOOP、フォルダは EISDIR、普通のファイルでなければ ENXIO。書き込み (読み取り専用でない、または `O_TRUNC`) は、nlink が 2 以上のファイルと setuid・setgid のファイルを断る。開き直しは `/proc/self/fd` からで、`O_CREAT` を付けない。
- 名前は `validate_component_name` で確かめる。readdir は確かめずに `to_string_lossy` で並べていた (作り直しでは、使えない名前を飛ばす)。
- FIFO・ソケット・デバイスは並べず、lookup でも返さない。
- SR-17: 所有者と ACL は設定から。chmod は 0o1777 で切り (setuid・setgid を落とす)、値が違い、かつ書ける人のときだけ。SD-56。
- SE-59: 取り込みはディスクの下限を確かめる (`admit_server_write`)。
- SR-91: 読み手 (SR-93 ではジョブも) には、後で開き直すパスではなく、開いた記述子 (`/proc/<pid>/fd/N` を持ち続ける) を渡す。
- 置き換えは `durable::replace_user_file*` (別名に書いて rename。mode と所有者を保ち、nlink が 2 以上と setuid は断る)。

### 操作

- lookup は `O_PATH` で開いて種類を見る。readdir は `O_RDONLY|O_DIRECTORY` で開いて名前順。
- 属性は stat から。mode は `& 0o7777`、ctime と crtime は誕生時刻、nlink は 1。拡張属性は `user.webdav.prop.*` だけ。symlink は並べるが、たどらず、作れない。
- FUSE の create・mknod・mkdir・symlink は EIO で断っていた (PA-28)。作り直しでは FileOps で作れるようにする。
- 取り込みは `openat(O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW)` に `mode & 0o777` で書き、chmod・sync・フォルダの fsync。mkdir は記述子のパスに作って chmod。
- unlink は `unlinkat`、rmdir は `unlinkat(AT_REMOVEDIR)` (ENOTEMPTY は NotEmpty)。rename は `renameat2(RENAME_NOREPLACE)`、置き換える rename はフラグ 0。
- ハードリンクは扱えないのに成功を返していた。作り直しでは Unsupported にする。
- statfs は固定の数字を返していた。作り直しではホストのディレクトリの statvfs。

### 移す試験

取り込みの空きの下限、`rename_entry_if` の置き換え、FIFO を並べず開かない、rmdir の途中で増えた項目、ハードリンクと setuid のファイルに書かず mode も変えない、読み手がパスでなく開いたファイルを受け取る (SR-91)、symlink から根の外へ出られない (SR-18)。

## gdrive (Google Drive)

### 設定と認証

- 設定は google_client_id・google_client_secret・google_refresh_token (必須)、google_root_folder_id (既定 `root`)、google_shared_drive_id、google_cache_dir (既定 `$RAG_DATA_DIR/cache/gdrive/<name>`。`scratch::prepare_private_dir` で 0700)、owner_uid・owner_gid・acl。
- OAuth のポップアップは `bootstrap/google_oauth.rs` (残っている)。アクセストークンは残り 60 秒を切ったら token の端点で取り直す。

### API の使い方

- `reqwest::blocking`。接続 10 秒、メタデータ 30 秒、転送は 120 秒 + 1 MiB ごとに 1 秒。`block_in_place` で実行時を止めない。再試行と 429 の扱いは無かった。
- 使っていた端点: files.get (fields は id・name・mimeType・size・createdTime・modifiedTime・parents・md5Checksum。404 は無し)、files.list (`'<id>' in parents and trashed=false`、pageSize 1000、supportsAllDrives、includeItemsFromAllDrives、共有ドライブは corpora=drive と driveId)、フォルダの作成、ファイルの作成 (multipart)、中身の更新 (PATCH uploadType=media)、名前の変更と移動 (PATCH addParents・removeParents)、ダウンロード (alt=media。400 は Google ドキュメントなどダウンロードできないもの)、DELETE (ゴミ箱を通さない)、about の quota。
- changes API は使っていなかった。作り直しでは使う (pageToken を `mounts.sync_cursor` に持つ)。

### マウントの外に出ない (PA-76・SD-58)

- 親をたどって根まで確かめる。lookup の予算は 64、循環を見つける。外へ動いた項目は忘れる。
- `get_inode_by_uuid` は形の正しい id (`[A-Za-z0-9_-]` の 1〜128 文字) だけを問い合わせ、見つからなかった id は 60 秒覚える (SC-44)。

### 属性と名前

- フォルダの mimeType ならフォルダ、ほかはファイル。mode は 0755・0644。時刻は modified・created から。
- 名前は `display_name` (SD-59): 使えない名前は直して、id の先頭 8 文字を ` (xxxxxxxx)` で付ける。

### キャッシュ

- `<cache>/<id>` と `<id>.version` (`size:md5:...` か `size:time:...`)。ダウンロードは一時ファイルから rename、0600 で `O_NOFOLLOW`。追い出しは無い。
- 書き手は id ごとに数える。書いたハンドルは dirty を付け、flush_on_close・fsync・drop のときに自分の記述子からアップロードする (PA-74)。truncate はダウンロードしてから set_len してアップロードする (PA-75)。
- statfs は about の quota。取れなければ 1 TiB。

### 移す試験

ネットワークの無いドライブは空のまま (PA-32)、マウントの中をたどる歩みと予算、設定の ACL、打ち間違えた ACL、形の悪い uuid を問い合わせない (SC-44)、キャッシュが変更に付いてくる (PA-73)、キャッシュのフォルダが自分だけ (SR-46)、キャッシュの写しが自分だけで symlink を通らない、書いたハンドルが自分のファイルをアップロードする (PA-74)、遅いドライブが実行時を止めない (W-4)、キャッシュに無いファイルの truncate で中身が残る (PA-75)、名前の直し (SD-59)、外へ動いた項目からどこにも行けない (SD-58)、親がマウントの中にある。

## 設定の使い手

- `BackendConfig.name` がマウントの位置で、`/` に置けるのは 1 つ。設定の保存はバックエンドを丸ごと置き換える。
- 設定を読む所: async-setup.sh (`FS_BACKENDS` の既定と `scripts/setup/normalize_fs_backends.py`)、`ai_unit_storage.rs` の `storage_json`、`converter_sandbox.rs` の `hidden_for` (path・google_cache_dir・プールを隠す)、`api/config.rs` の `has_object_backend`、フロントの `UnifiedConfigForm`・`configService` (`validateBackendAccess`、根の数、fs の path が絶対パスか、gdrive の資格情報)。
