# VFS / FsEvent 網羅性の監査

調査日: 2026-09-10 / 対象: `apps/backend-rs/src/vfs/`, `api/`, `workers/`
関連: [vfs-sqlite-busy.md](vfs-sqlite-busy.md)（同じ VFS の別問題。修正が競合しうる）

観点は3つ:

1. 未実装の FUSE オペレーションがないか
2. すべての変更操作が `FsEvent` を通過しているか
3. `FsEvent` を経由せず DB / ストレージを直接いじっている箇所がないか

結論を先に書くと、**(1) は実質問題なし（1点だけ実バグ）、(2) に穴が10箇所、(3) は「生SQLで殴っている箇所はゼロだが、
FsEvent を出さずにストアを書き換える経路が複数ある」**。加えてイベントを *受ける* 側にも2件の致命的な欠陥がある。

---

## 1. FUSE オペレーションの網羅性

`fuser` 0.14 の `Filesystem` トレイトのうち [`vfs/fuse.rs`](../../apps/backend-rs/src/vfs/fuse.rs) が実装しているのは 31 個。
未実装は以下だが、**いずれも実害はない**:

| 未実装 | 判定 |
| --- | --- |
| `forget` / `batch_forget` | inode は永続・参照カウントしていないので no-op で正しい |
| `init` / `destroy` | 既定実装で足りる（capability 交渉をしていないだけ） |
| `copy_file_range` / `lseek` / `readdirplus` | `ENOSYS` を返すとカーネルが read+write / 通常 readdir にフォールバックする。性能のみ |
| `bmap` / `ioctl` / `poll` | 通常のファイルシステムでは不要 |
| `exchange` / `setvolname` / `getxtimes` | macOS 専用。Linux では呼ばれない |

### (1-a) 実バグ: `rename` の `flags` を捨てている

[`vfs/file.rs:760`](../../apps/backend-rs/src/vfs/file.rs#L760) は `_flags: u32` として `renameat2` のフラグを無視する。

- `RENAME_NOREPLACE` … 「既存なら失敗させる」意図が無視され、**黙って上書きする**
- `RENAME_EXCHANGE` … 「2つを入れ替える」が普通の rename になり、**片方が消える**

`RENAME_EXCHANGE` を使うのは coreutils の `mv --exchange`、一部のエディタ、`renameat2` を直接叩くツール。
未対応なら `EINVAL` を返すのが正しい。

- ✅ `rename` で `flags` を検査し、`RENAME_NOREPLACE` は既存時に `EEXIST`、`RENAME_EXCHANGE` は `EINVAL` を返す — 実装済み（`RENAME_WHITEOUT` と未知フラグも `EINVAL`）

---

## 2. FsEvent を出していない変更操作（VFS 内）

`FsEvent` を送っているのは create / mknod / mkdir / rmdir / unlink / rename / release / setxattr(ACL) / removexattr(ACL) / symlink・link（ただし `AclUpdated` のみ）。
以下は**ファイルの内容やメタデータを変えているのにイベントを出さない**。

### (2-a) `setattr` が一切イベントを出さない ★重要

[`vfs/attr.rs:206`](../../apps/backend-rs/src/vfs/attr.rs#L206) の `setattr` は
`chmod` / `chown` / `utimens` / `truncate` を実行するが `event_tx.send` を一度も呼ばない。

- `truncate(2)`（パス指定。`truncate -s 0 file`、`: > file` など）は**内容が変わるのに `FileModified` が飛ばない**
  → RAG のベクタ・サムネイル・photo asset が古いまま残る
  （`open(O_TRUNC)` 経由なら `release` が拾うので、落ちるのはパス指定 truncate と `ftruncate` 後に読み取り専用で閉じるケース）
- `chmod` / `chown` は権限を変えるのに `AclUpdated` が飛ばない。
  同じ意味を持つ `setxattr system.acl`（[`vfs/xattr.rs:123`](../../apps/backend-rs/src/vfs/xattr.rs#L123)）は
  ちゃんと `AclUpdated` を出しているので、POSIX 経路だけが抜けている

- ✅ `setattr` の size 変更時に `FileModified` を送る — 実装済み（同 inode を書き込みで開いたハンドルがあれば release に任せる）
- ✅ `setattr` の mode/uid/gid 変更時に `AclUpdated` を送る（`propagate_visibility` の結果も併せて配る） — 実装済み。utimens / flags は新設の `AttributesChanged`

### (2-b) `fallocate` が inode を直接書き換えてイベントを出さない

[`vfs/file.rs:616`](../../apps/backend-rs/src/vfs/file.rs#L616) は `save_inode` で size/mtime/ctime を更新するが無音。
`fallocate` でファイルを伸ばした後に閉じれば `release` が `FileModified` を出すので実害は小さいが、
`update_content_metadata` を使わず自前で inode を組み立てている点も他と不整合。

- ✅ `fallocate` を `update_content_metadata` 経由に統一し、`FileModified` を送る — 実装済み

### (2-c) `rename` の上書き先に `FileDeleted` が飛ばない ★重要

[`vfs/file.rs:894-898`](../../apps/backend-rs/src/vfs/file.rs#L894-L898) は上書き先の inode を
`unlink_child` + `remove_inode_data` + `remove_inode` で消すが、**`FileDeleted` を送らない**。

結果、消えたファイルの Qdrant ベクタ・photo asset・サムネイルが**永久に残る**。
`mv a b`（b が既存）と、git/エディタの「一時ファイルを書いて本体に rename する」パターンが直撃する。

同じ状況の WebDAV MOVE は [`api/webdav.rs:1706`](../../apps/backend-rs/src/api/webdav.rs#L1706) で
`delete_recursive`（= 1ファイルごとに `FileDeleted` を出す）を呼んでおり、**FUSE 側だけが例外**。

- ✅ `rename` の上書き経路で、消した inode の `FileDeleted { file_uuid }` を送る — 実装済み（ディレクトリなら `DirectoryDeleted`、ハードリンク残存なら `file_uuid: None`）

### (2-d) `symlink` / `link` が `FileCreated` を出さない

[`vfs/link.rs:112`](../../apps/backend-rs/src/vfs/link.rs#L112) と
[`vfs/link.rs:220`](../../apps/backend-rs/src/vfs/link.rs#L220) は `AclUpdated` だけを送る。
新しい名前がツリーに現れたのにフロントの fs ウォッチャに通知が行かないので、
`ln` / `ln -s` の直後は一覧が更新されない。

symlink は中身がないので RAG 対象外で問題ないが、hard link は既存ファイルの新しい名前なので
（uuid ベースの RAG では再インデックス不要とはいえ）UI 更新のために通知は必要。

- ✅ `symlink` / `link` の成功時に `FileCreated` を送る — 実装済み

### (2-e) `unlink` が hard link 残存時にも `file_uuid` 付きで `FileDeleted` を出す ★重要

[`vfs/file.rs:724`](../../apps/backend-rs/src/vfs/file.rs#L724) で `other_links_remain` を判定して
物理削除はスキップするのに、[`:743`](../../apps/backend-rs/src/vfs/file.rs#L743) の `FileDeleted` は
`file_uuid` を無条件に載せる。
[`workers/rag_event_worker.rs:67`](../../apps/backend-rs/src/workers/rag_event_worker.rs#L67) は
`file_uuid: Some(_)` を見て即 `rag_delete` を積むので、**まだ存在するファイルのベクタが消える**。

- ✅ `other_links_remain` のときは `file_uuid: None` で送る — 実装済み

### (2-f) 削除・移動系で `propagate_visibility` の結果を捨てている

`affected` を配っている経路（create / mkdir / symlink / link / setxattr）と、捨てている経路がある。捨てているのは:

- [`vfs/file.rs:145`](../../apps/backend-rs/src/vfs/file.rs#L145) `mknod`
- [`vfs/file.rs:738`](../../apps/backend-rs/src/vfs/file.rs#L738) `unlink`
- [`vfs/file.rs:914-916`](../../apps/backend-rs/src/vfs/file.rs#L914-L916) `rename`
- [`api/files.rs:2114`](../../apps/backend-rs/src/api/files.rs#L2114) `create_directory`
- [`api/files.rs:2400`](../../apps/backend-rs/src/api/files.rs#L2400) delete
- [`api/files.rs:2818-2819`](../../apps/backend-rs/src/api/files.rs#L2818-L2819) batch move
- [`api/webdav.rs:1909-1910`](../../apps/backend-rs/src/api/webdav.rs#L1909-L1910) MOVE
- [`ai_chat/operations.rs:131-132`](../../apps/backend-rs/src/ai_chat/operations.rs#L131-L132) / [`:173`](../../apps/backend-rs/src/ai_chat/operations.rs#L173)

「作ると通知されるが、消す・動かすと通知されない」という非対称。ゴースト可視性が縮んだ側の
ディレクトリがクライアントに残り続ける。

- ✅ 上記 8 箇所で `affected` を `AclUpdated` として配る（ヘルパ関数に切り出すのが妥当） — 実装済み（`VirtualFS::refresh_visibility_from` / `def::propagate_visibility_and_notify`）

### (2-g) `release` が benchmark ファイルで `reply.ok()` を返さない

[`vfs/file.rs:541`](../../apps/backend-rs/src/vfs/file.rs#L541) の
`if inode_arc.name.starts_with(".noscan_benchmark") { return; }` は
関数末尾の `reply.ok()` を飛ばして `ReplyEmpty` を drop する。
fuser の `Drop for ReplyRaw` は未応答の reply を **EIO で返す**ため、
**ベンチマークファイルの `close()` が必ず EIO になる**。

- ✅ `return` を `reply.ok(); return;` に直す（または `FileModified` だけスキップする形に組み替える） — 実装済み（バックグラウンド処理だけスキップ）

---

## 3. FsEvent を経由しない DB / ストレージ書き換え

**生 SQL を書いている箇所は `stores/` の外に存在しない。** `rusqlite` を import しているのは
[`api/db.rs`](../../apps/backend-rs/src/api/db.rs)（ユーザーがアップロードした .db ファイルを
`immutable=1&mode=ro` でプレビューするだけ。システム DB とは無関係）と
[`workers/task_queue.rs`](../../apps/backend-rs/src/workers/task_queue.rs) のみ。
すべての書き込みは `MetadataStore` トレイト経由。ここは設計どおり。

ただし「トレイト経由だがイベントを出さない」経路がある。

### (3-a) dedup worker が file_uuid を書き換えて無音 ★重要

[`workers/dedup_worker.rs`](../../apps/backend-rs/src/workers/dedup_worker.rs) は重複を見つけると
`inode.file_uuid` を既存 CAS uuid に**差し替え**、古い物理ファイルを削除する（`:117-127`）。
`FsEvent` は一切出さない。

問題は `release` の時点で **dedup と RAG インデックスが同時に走り出す**こと
（[`vfs/file.rs:545`](../../apps/backend-rs/src/vfs/file.rs#L545) が dedup キューに投げ、
[`:557`](../../apps/backend-rs/src/vfs/file.rs#L557) が `FileModified` を送る）。
`rag_event_worker` は `get_inode` した時点の `file_uuid` でタスクを積むので、
**dedup が終わる前に読んだ場合、削除済み uuid でインデックスされる**。
大きいファイル（sha256 に時間がかかる）ほど当たりやすい。

- ✅ dedup が uuid を差し替えたら `FileModified` を送る（後段が新 uuid で再インデックスする） — `dedup_worker.rs` に実装済み。**ただし `start_dedup_worker` は初回コミット以来呼び出し元が無く、dedup は実運用で動いていない**（`VirtualFS` の `dedup_sender` は再帰サイズ計算スレッド行き）。配線は B-3 の CoW 解決後に別途判断
- ✅ もしくは dedup 完了を待ってから `FileModified` を送るよう `release` の順序を変える — 不要（上の方式を採用）

### (3-b) dedup worker の ref_count が上書き保存ごとに増える

[`workers/dedup_worker.rs:136`](../../apps/backend-rs/src/workers/dedup_worker.rs#L136)（新規コンテンツ経路）は
毎回 `increment_ref_count(&uuid)` を呼ぶ。同じファイルを2回上書き保存すると内容ハッシュが変わって
この経路を通るため、inode は1個なのに ref_count が 2 になる。
削除時に [`object_storage_backend.rs:368`](../../apps/backend-rs/src/storage/object_storage_backend.rs#L368) が
`refs > 1` を見て decrement だけして帰るので、**物理ファイルが永久に残る**。

- ✅ 新規コンテンツ経路では、その inode が既にこの uuid を参照済みかを見て increment を1回に限定する — 実装済み（`register_unique_blob`: `ref_count == 0` のときだけ increment）。同じく現状は動いていないコード

### (3-c) WebDAV PROPPATCH が無音

[`api/webdav.rs:858`](../../apps/backend-rs/src/api/webdav.rs#L858) は `save_inode` で
プロパティと ctime を書き換えるがイベントなし。影響は UI 更新の遅延のみ。

- ✅ PROPPATCH 後に `FileModified` を送る — `AttributesChanged` を送るよう実装（`FileModified` だと Finder の PROPPATCH ごとに再インデックスが走るため）

### (3-d) CoW がないので dedup された「別のファイル」が無音で書き換わる ★重要（本件の範囲外だがデータ破損級）

`ObjectStorageBackend::open`（[`:286`](../../apps/backend-rs/src/storage/object_storage_backend.rs#L286)）と
`replace_file_contents`（[`:464`](../../apps/backend-rs/src/storage/object_storage_backend.rs#L464)）、
EXIF 回転の `write_orientation`（[`api/files.rs:1591`](../../apps/backend-rs/src/api/files.rs#L1591)）は、
いずれも **ref_count を見ずに共有 blob をその場で書き換える**。

dedup で N 個の inode が1つの uuid を共有している状態で片方を編集すると、
- 残り N-1 個のファイルの中身も変わる（ユーザーから見れば無関係なファイルの破壊）
- イベントは編集した1個分しか出ない（`get_inode_by_uuid` は inode を1つしか返さない）ので、
  残りの RAG ベクタ・サムネイル・photo asset は古い内容のまま

さらに `open` は書き込み時に `paths[0]` しか開かないため、
オブジェクトストレージのレプリカが複数ある構成では**レプリカ間で内容が食い違う**
（`replace_file_contents` は全 path に書くので、経路によって挙動が違う）。

- ✅ 書き込み前に `get_ref_count(uuid) > 1` なら新 uuid にコピーしてから書く（copy-on-write） — dedup を削除して blob 共有の経路自体を無くした（vfs-fsevent-audit.md B-3）。`inodes.blob_id` は UNIQUE
- [ ] `open` の書き込みパスもレプリカ全部に反映されるようにする（または単一 path 構成を明示的に強制する） — 未対応。dedup とは無関係のミラー整合性の問題（`rebuild_worker` も未配線）。別件として扱う

---

## 4. FsEvent を受ける側の欠陥

### (4-a) `Lagged` で worker が永久に死ぬ ★重要

`tokio::sync::broadcast` の `recv()` は取りこぼしがあると `Err(Lagged(n))` を返す。これは**回復可能**で、
受信を続ければ後続のイベントは届く。ところが:

- [`workers/photo_event_worker.rs:54`](../../apps/backend-rs/src/workers/photo_event_worker.rs#L54) `while let Ok(event) = event_rx.recv().await`
- [`workers/media_metadata_event_worker.rs:39`](../../apps/backend-rs/src/workers/media_metadata_event_worker.rs#L39) 同じ

この2つは **最初の `Lagged` でループを抜け、プロセスが生きている間ずっと写真インデックスと
メディアメタデータ抽出が止まる**（ログも出ない）。
バス容量は [`main.rs:577`](../../apps/backend-rs/src/main.rs#L577) の 1024。
dispatcher が下流 mpsc（容量 4096）で詰まると `recv()` が呼ばれず即座に溢れるので、
大量アップロードやディレクトリ再帰コピーで現実的に踏む。

`rag_event_worker`（[`:72`](../../apps/backend-rs/src/workers/rag_event_worker.rs#L72)）、
`thumbnail_worker`（[`:133`](../../apps/backend-rs/src/workers/thumbnail_worker.rs#L133)）、
`photo_preview_worker`（[`:204`](../../apps/backend-rs/src/workers/photo_preview_worker.rs#L204)）は
正しく `Lagged` を continue している。SSE 側は `BroadcastStream` + `filter_map` なので影響なし。

- ✅ `photo_event_worker` の recv ループを `Lagged` continue + 警告ログに直す — 実装済み
- ✅ `media_metadata_event_worker` の recv ループを同様に直す — 実装済み

### (4-b) `thumbnail_worker` が `FileDeleted` を処理しない

[`workers/thumbnail_worker.rs:141`](../../apps/backend-rs/src/workers/thumbnail_worker.rs#L141) は
`FileCreated` / `FileModified` だけを見る。`remove_cached_thumbnails` は再生成時にしか呼ばれないので、
**削除されたファイルのサムネイルがキャッシュに残り続ける**。
`photo_event_worker` の Delete も DB 行を消すだけで `remove_cached_photo_previews` を呼んでいない
（[`:242-268`](../../apps/backend-rs/src/workers/photo_event_worker.rs#L242-L268)）。

- ✅ `thumbnail_worker` で `FileDeleted` を受けて `remove_cached_thumbnails` を呼ぶ — 実装済み（uuid が他 inode から未参照のときのみ）
- ✅ `photo_event_worker` の Delete で `remove_cached_photo_previews` を呼ぶ — 既に `PhotoEvent::AssetDeleted` 経由で `photo_preview_worker` が削除していた（見落とし）。そこに uuid 共有ガードを追加

### (4-c) `FileDeleted` → `rag_delete` が uuid 共有を考慮しない ★重要

[`workers/rag_event_worker.rs:100`](../../apps/backend-rs/src/workers/rag_event_worker.rs#L100) は
uuid だけで Qdrant のベクタを消す。dedup で uuid を共有している inode が他にあっても消す。
つまり**同じ内容のファイルを2つ置いて片方を削除すると、残った方が RAG から消える**。
photo 側は ino キーなので同じ問題はない（`list_assets_by_ino`）。

- ✅ `rag_delete` を積む前に `get_ref_count(uuid)` / 同 uuid の inode 残存を確認する — 実装済み（`util::uuid_still_referenced` = `get_inode_by_uuid`）

### (4-d) `Renamed` はディレクトリ配下の path メタデータを直せない（既知・仕様）

`rag_event_worker` の doc comment が明記しているとおり、`Renamed` は**名前が変わったときだけ**再インデックスする。
ディレクトリの改名・移動では配下ファイルの Qdrant `path` メタデータが古いまま残る
（再インデックスは whisper / frame caption を含む GPU パイプライン全体をやり直すため、意図的に避けている）。
photo 側は `AssetsMoved` で `virtual_path` を書き換えて対応済み。

- ✅ Qdrant の payload だけを更新する軽量タスク（`rag_repath`）を追加するか、この制約を仕様として明記する — 仕様として明記（vfs-fsevent-audit.md C-3）。`rag_repath` は未実装の改善候補

---

## 5. FUSE 単一スレッド制約に触れる箇所

[vfs-sqlite-busy.md](vfs-sqlite-busy.md) の「FUSE は単一スレッド」を踏まえた追加の指摘。

### (5-a) `setlk` のブロッキング待ちがマウント全体を止める

[`vfs/lock.rs:60`](../../apps/backend-rs/src/vfs/lock.rs#L60) の `setlk` は `sleep == true` のとき
`F_OFD_SETLKW` を同期 `fcntl` で呼ぶ。ロックが取れるまで FUSE のディスパッチループが止まるので、
**1プロセスがブロッキング flock を待つ間 `/mnt/rag` 全体がフリーズする**。

加えて対象は「backend の共有 blob の fd」なので、dedup で uuid を共有した無関係な
ファイル同士がロックを取り合う。inline ファイル（`as_raw_fd()` が `None`）は `EBADF` になる。

- ✅ `setlk` のブロッキング待ちを禁止する（`sleep` でも非ブロッキングで試して `EAGAIN`）か、ロックを自前テーブルで管理する — dup した fd でヘルパースレッドが `F_OFD_SETLKW` を待ち、そこから reply する方式で実装（セマンティクスを保ったままディスパッチスレッドを止めない）

### (5-b) read / lookup ごとに audit ログを同期 INSERT している ★重要

[`vfs/fuse.rs`](../../apps/backend-rs/src/vfs/fuse.rs) は `lookup` / `open` / `read` / `write` / `access` などで
`log_action` を呼び、[`metadata_store_sqlite.rs:1046`](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L1046) の
`log_audit` が **write コネクションに `INSERT` を1件走らせる**。
つまり**読み取り 1 回ごとに DB 書き込みが 1 回**。

さらに [`vfs/file.rs:436`](../../apps/backend-rs/src/vfs/file.rs#L436) の `write` は
FUSE の書き込みチャンク（既定 128KB）ごとに `update_content_metadata` → `save_inode` を呼ぶ。

これが vfs-sqlite-busy.md の `SQLITE_BUSY_SNAPSHOT` を発生させる WAL 前進の主要な供給源になっている。
同ファイルは競合相手として dedup worker だけを挙げていたが、**audit ログの方が桁違いに多い**。
詳細と修正方針への影響は [vfs-sqlite-busy.md の「追記 (2026-09-10)」](vfs-sqlite-busy.md#追記-2026-09-10--競合相手の主役は-audit-ログ)に
書き足したので、**チェックボックスはそちらで管理する**（ここでは重複させない）。

---

## 6. 軽微 / デッドコード

- ✅ [`vfs/def.rs:307`](../../apps/backend-rs/src/vfs/def.rs#L307) `increment_ref` と
      [`:315`](../../apps/backend-rs/src/vfs/def.rs#L315) `decrement_ref` は呼び出し元がゼロ。削除する
- ✅ ディレクトリ削除のイベント種別が経路で違う:
      FUSE `rmdir` と WebDAV DELETE は `DirectoryDeleted`、
      [`api/files.rs:2405`](../../apps/backend-rs/src/api/files.rs#L2405) は `FileDeleted` を送る。統一する
- ✅ [`vfs/attr.rs:143`](../../apps/backend-rs/src/vfs/attr.rs#L143) `truncate` は
      `inode.size == size` で早期 return するため mtime が更新されない（POSIX では更新される）
- ✅ `setxattr` / `removexattr` の非 ACL xattr は無音。xattr を UI に出す予定があるなら要検討 — `AttributesChanged` を送るよう実装

---

進捗はこのファイルのチェックボックスを 1 件直すごとに ✅ へ更新すること（先回りして付けない）。

## 実施記録 (2026-09-12)

(3-d) の 2 点目（ミラーへの書き込み反映）以外を実装。copy-on-write は dedup 削除で不要になった。詳細な対応内容と前提の訂正（dedup worker が配線されていない件）は [vfs-fsevent-audit.md](vfs-fsevent-audit.md) の各項目に記載。
