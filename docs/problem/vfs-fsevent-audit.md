# VFS / FUSE — FsEvent 網羅性と「DB 直接操作」の監査

調査日: 2026-09-10 / 対象: `apps/backend-rs/src/vfs/` 全体 + FsEvent の発火側・購読側全経路
関連: [`vfs-sqlite-busy.md`](./vfs-sqlite-busy.md)（同じ VFS の SQLite 競合問題。2026-09-12 実装済み）

## 結論(要約)

- **FUSE コールバックの実装漏れは実質ない。** fuser 0.14 の `Filesystem` 31 メソッドを実装済みで、
  未実装は `init` / `destroy` / `forget` / `batch_forget` / `readdirplus` / `copy_file_range` /
  `lseek` / `ioctl` / `poll` / `bmap` と macOS 専用 3 つ。いずれも既定実装（ENOSYS →カーネルが
  フォールバック、または no-op）で正しく、inode を永続 ID で扱う設計上 `forget` も不要。
- **問題は「実装した FUSE 操作から FsEvent が出ていない」ケース。** 書き込み系 11 操作のうち
  `setattr`(truncate/chmod/chown/utimens) / `fallocate` / `symlink` / `link` / `rename` の上書き先が
  **無音**。RAG インデックス・写真アセット・サムネイルがそのまま stale になる。
- **DB を「直接」いじる経路（生 SQL / 別接続）は VFS 外に無い。** `rusqlite` を import しているのは
  `stores/` 以外では `api/db.rs`（ユーザーがアップロードした .db を read-only/immutable で
  プレビューするだけ）と `workers/task_queue.rs` のみ。全部 `MetadataStore` trait 経由。
  ただし **trait 経由で inode を書き換えつつ FsEvent を出さない**箇所が VFS 外にもある（下記 B-1）。

---

## A. FsEvent が出ていない FUSE 操作

### ✅ A-1. `setattr` が一切イベントを出さない — **最重要**

> **対応 (2026-09-12)**: `attr.rs` の `setattr` が変更内容ごとに発火するようにした。size 変更 → `FileModified`（ただし同じ inode を書き込みで開いているハンドルがあれば release 側に任せて二重発火しない）、mode/owner 変更 → `AclUpdated` + 親からの可視性再計算、utimens/flags → 新設の `AttributesChanged`（内容・権限は不変のメタデータ更新。RAG/サムネイル/写真は無視し、FE は再描画のみ）。

[`vfs/attr.rs:198-292`](../../apps/backend-rs/src/vfs/attr.rs#L198-L292) の `setattr` に `event_tx` の
呼び出しが 1 つも無い。内訳:

| 経路 | 変わるもの | 本来必要なイベント |
| --- | --- | --- |
| `truncate` (`size`) → [`attr.rs:135`](../../apps/backend-rs/src/vfs/attr.rs#L135) | **ファイル内容** | `FileModified` |
| `chmod` → [`attr.rs:159`](../../apps/backend-rs/src/vfs/attr.rs#L159) | 権限 | `AclUpdated` |
| `chown` → [`attr.rs:167`](../../apps/backend-rs/src/vfs/attr.rs#L167) | owner | `AclUpdated` |
| `utimens` → [`attr.rs:181`](../../apps/backend-rs/src/vfs/attr.rs#L181) | mtime | (FE の再描画のみ) |

`truncate -s 0 file` / `truncate(2)`（パス指定、fd を開かない）は release を通らないので
**内容が変わったのに RAG ベクタ・サムネイル・写真アセットが一切更新されない**。
`ftruncate` は書き込み fd 経由なので release の `FileModified` に救われるが、それは偶然。

`chmod` / `chown` は POSIX 側の ACL 変更なのに、対応する
[`xattr.rs:123`](../../apps/backend-rs/src/vfs/xattr.rs#L123)（`setxattr system.acl`）は
`AclUpdated` を出す。**同じ意味の操作で片方だけ無音**という非対称。

### ✅ A-2. `rename` の上書き先 inode が無音で消える

> **対応 (2026-09-12)**: 上書き先を消した直後に `FileDeleted`（ハードリンク残存時は `file_uuid: None`）または `DirectoryDeleted` を送る。

[`vfs/file.rs:894-901`](../../apps/backend-rs/src/vfs/file.rs#L894-L901) は上書き対象を
`unlink_child` → `remove_inode_data` → `remove_inode` で消すが、**`FileDeleted` を出さない**。
`mv a b`（b が既存）でこうなる。
[`rag_event_worker`](../../apps/backend-rs/src/workers/rag_event_worker.rs) は `FileDeleted` だけを
`rag_delete` に変換するので、**b の Qdrant ベクタと写真アセットが永久に残る**。

WebDAV / Web API の同等パスは正しい（[`webdav.rs:1706`](../../apps/backend-rs/src/api/webdav.rs#L1706),
[`upload.rs:726`](../../apps/backend-rs/src/api/upload.rs#L726) はどちらも `delete_recursive` を通し、
そこがファイル単位の `FileDeleted`(uuid 付き) を出す）。**FUSE だけが例外**。

### ✅ A-3. `fallocate` が無音

> **対応 (2026-09-12)**: `update_content_metadata` 経由に統一し `FileModified` を送る。

[`vfs/file.rs:630-643`](../../apps/backend-rs/src/vfs/file.rs#L630-L643) は `save_inode` で size/mtime を
書き換えるだけ。`FileModified` なし。

### ✅ A-4. `symlink` / `link` が `FileCreated` を出さない

> **対応 (2026-09-12)**: どちらも成功時に `FileCreated` を送る。

- [`vfs/link.rs:106-120`](../../apps/backend-rs/src/vfs/link.rs#L106-L120) — symlink は
  `AclUpdated`(可視性伝播分) だけ
- [`vfs/link.rs:206-220`](../../apps/backend-rs/src/vfs/link.rs#L206-L220) — hardlink も同様

新しい名前がディレクトリに現れたのに、SSE 購読者
（[`api/system.rs:31`](../../apps/backend-rs/src/api/system.rs#L31) 経由のフロント fs-watcher）に
届かない。同じ「エントリ追加」である `mknod` / `create` / `mkdir` は出している。

### ✅ A-5. `mknod` だけ可視性伝播の `AclUpdated` を捨てている

> **対応 (2026-09-12)**: `VirtualFS::refresh_visibility_from` / `def::propagate_visibility_and_notify` を追加し、mknod・unlink・rename・`api/files.rs`（create_directory / delete / batch move）・WebDAV MOVE・ai_chat の move/delete の全 8 箇所をこれ経由に統一。

[`vfs/file.rs:137`](../../apps/backend-rs/src/vfs/file.rs#L137) は `propagate_visibility` の戻り値
（変化した祖先ディレクトリ）を破棄。`create`([`file.rs:277-286`](../../apps/backend-rs/src/vfs/file.rs#L277-L286)) /
`mkdir` / `symlink` / `link` / `rmdir` は全部ループして `AclUpdated` を出しているので、ここだけ抜けている。
Web API 側の `create_directory`([`api/files.rs:2110`](../../apps/backend-rs/src/api/files.rs#L2110)) も同じ抜け。

### ✅ A-6. `setxattr` / `removexattr` の非 ACL xattr が無音

> **対応 (2026-09-12)**: 非 ACL xattr と WebDAV PROPPATCH は `AttributesChanged` を送る（`FileModified` だと Finder の PROPPATCH ごとに再インデックスが走るため別バリアントにした）。ACL 側も従来の伝播分に加えて当該 inode 自身の `AclUpdated` を送るようにした。

[`xattr.rs:155`](../../apps/backend-rs/src/vfs/xattr.rs#L155),
[`xattr.rs:250`](../../apps/backend-rs/src/vfs/xattr.rs#L250)。
`system.acl` 以外は `save_inode` のみ。WebDAV PROPPATCH
([`webdav.rs:858`](../../apps/backend-rs/src/api/webdav.rs#L858)) も同様。
優先度は低いが、「inode を書いたら必ずイベント」という規約からは外れている。

---

## B. FsEvent を通らずに inode / blob の同一性を書き換える箇所

### ✅ B-1. dedup worker が `file_uuid` を差し替えるのに無音 — **最重要**

> **対応 (2026-09-12)**: **前提の訂正**: `start_dedup_worker` は初回コミット以来どこからも呼ばれていない。`VirtualFS::new` の `dedup_sender` 受信側は `get_recursive_size` を呼ぶだけのスレッドで、dedup は実運用では一度も動いていない（`blobs.hash` / `content_hash` も常に NULL）。したがってこの競合は現状発生しない。同日中に dedup そのものを削除した（B-3 参照）。

[`workers/dedup_worker.rs:117-131`](../../apps/backend-rs/src/workers/dedup_worker.rs#L117-L131) は
CAS ヒット時に `inode.file_uuid` を既存 uuid に差し替え、古い物理ファイルを削除する。
**`FsEvent` は 1 つも出ない。**

これは release 時の 2 系統と競合する（[`vfs/file.rs:540-560`](../../apps/backend-rs/src/vfs/file.rs#L540-L560)):

1. `dedup_sender.send(ino)` → dedup スレッド（ハッシュ計算 = 遅い）
2. `FsEvent::FileModified` → rag_event_worker が `metadata.get_inode(ino).file_uuid` を読んで
   `rag_index` タスクを積む（[`rag_event_worker.rs:143`](../../apps/backend-rs/src/workers/rag_event_worker.rs#L143)）

2 が先に走ると **dedup 前の uuid** でインデックスが作られ、その uuid の物理ファイルは
直後に dedup が消す。結果: 孤児ベクタが残り、本来の uuid では未インデックス。
大きいファイルほど（ハッシュに時間がかかる分）確実に踏む。

対策の方向: dedup 完了時に `FileModified` を出して再インデックスさせる、または
uuid が変わったときだけ `FsEvent` を出す新バリアントを足す。

### ✅ B-2. `FileDeleted` → `rag_delete` が「まだ生きている uuid」を消す

> **対応 (2026-09-12)**: 購読側で `util::uuid_still_referenced`（= `get_inode_by_uuid` が Some）を確認し、他の inode がまだ参照していれば `rag_delete`・サムネイル削除・写真プレビュー削除をスキップする（FUSE/WebDAV/API/ai_chat の全経路を 1 箇所で救う）。発火側も `unlink` でハードリンク残存時は `file_uuid: None` にした。

[`rag_event_worker.rs:65-70`](../../apps/backend-rs/src/workers/rag_event_worker.rs#L65-L70) は
`file_uuid` を無条件に `rag_delete` へ渡す。しかし uuid は複数 inode で共有されうる:

- **dedup**: `remove_inode_data` は `ref_count > 1` なら物理ファイルを残す
  ([`object_storage_backend.rs:367-370`](../../apps/backend-rs/src/storage/object_storage_backend.rs#L367-L370))
- **ハードリンク**: [`vfs/file.rs:724`](../../apps/backend-rs/src/vfs/file.rs#L724) は
  `other_links_remain` なら inode を残すが、`FileDeleted`(uuid 付き) は**そのまま出す**
  ([`file.rs:737-745`](../../apps/backend-rs/src/vfs/file.rs#L737-L745))

つまり **2 つある重複コピーの片方を消すと、生き残った側の RAG インデックスが消える**。
`FileDeleted` 発火側で「この uuid を参照する inode が他に無い」ことを確認するか、
worker 側で `get_ref_count` / `get_inode_by_uuid` を見る必要がある。

### ✅ B-3. 共有 blob への in-place 書き込み（copy-on-write が無い）

> **解消 (2026-09-12)**: copy-on-write を実装するのではなく **dedup を削除**して「別 inode が blob を共有する経路」自体を無くした（`dedup_worker` / `DedupStatsStore` / CAS・ref_count の trait メソッドと列 / `dedup_secure_verify` 設定 / セットアップ画面のトグルを削除、`inodes.blob_id` に UNIQUE インデックス）。理由: dedup は初回コミット以来一度も配線されておらず、有効化するには (1) 単一スレッドの FUSE で open/write 時に GB 級ファイルを丸ごとコピーする CoW、(2) uuid キーの RAG インデックスが重複ファイルの片方の path を失う問題、(3) ref_count のクラッシュ整合性、の 3 つを解く必要があり、個人〜小規模用途の節約量に見合わない。API / WebDAV のコピーは `import_file` で実体を複製する。**ハードリンクは同一 inode の別名**なので片方への書き込みが両方に見えるのは POSIX の正しい挙動で、本項の対象ではない。

[`object_storage_backend.rs:286-350`](../../apps/backend-rs/src/storage/object_storage_backend.rs#L286-L350)
の `open()` は書き込みでも `inode.file_uuid` の実体を**そのまま**開く。`ref_count` を見ていない。
同型: [`replace_file_contents`](../../apps/backend-rs/src/storage/object_storage_backend.rs#L464)（エディタ保存）、
[`rotate_image_file`](../../apps/backend-rs/src/api/files.rs#L1591)（EXIF 回転）はどちらも
`get_inode_by_uuid` で**1 つ**の inode を取り、共有 blob を書き換えて、その 1 つ分の
`FileModified` しか出さない。

結果: dedup で 2 つに共有された blob を片方から編集すると、**もう片方の内容も黙って変わり**、
そちらにはイベントが飛ばないので RAG / サムネイル / 写真アセットが実体とズレる。
（データ破壊系。A/B とは別クラスの問題として扱うべき）

### ✅ B-4. 再書き込みごとに `ref_count` が増える(物理ファイルのリーク)

> **対応 (2026-09-12)**: B-1 と同じく dedup 自体が動いていないため現状は発生しない。同日中に dedup そのものを削除した（B-3 参照）。`blobs.hash` / `blobs.ref_count` / `inodes.content_hash` 列も撤去。

[`dedup_worker.rs:134-137`](../../apps/backend-rs/src/workers/dedup_worker.rs#L134-L137) の
「New Unique Content」分岐は、内容が変わるたびに `increment_ref_count(&uuid)` を呼ぶ。
inode が 1 つしか無くても 2 回書けば `ref_count = 2` になり、削除時に
[`object_storage_backend.rs:367`](../../apps/backend-rs/src/storage/object_storage_backend.rs#L367) が
`refs > 1` と判断して**物理ファイルを消さない**。

（`set_cas_uuid` は同一 blob_id の hash を上書きするので CAS マップの汚染は起きない。
リークするのはバイト列だけ。）

---

## C. 購読側の欠陥(イベントは正しく出ているのに処理されない)

### ✅ C-1. `Lagged` で photo / media worker が**永久に死ぬ** — **最重要**

> **対応 (2026-09-12)**: 両 worker の dispatcher を `Lagged` → 警告ログ + continue、`Closed` → break に修正。

```rust
// workers/photo_event_worker.rs:54
while let Ok(event) = event_rx.recv().await {
// workers/media_metadata_event_worker.rs:39
while let Ok(event) = event_rx.recv().await {
```

`broadcast::Receiver::recv()` の `Err(Lagged(n))` は**回復可能**（次の recv は成功する）だが、
`while let Ok(..)` は最初の `Lagged` でループを抜ける。dispatcher タスクが終了し、
以後プロセスが生きている限り写真インデックスとメディアメタデータの更新が**完全に止まる**。

`event_tx` は容量 1024（[`main.rs:577`](../../apps/backend-rs/src/main.rs#L577)）。
dispatcher が内部 mpsc（4096）を埋めて `send().await` でブロックすると broadcast 側が溢れるので、
一括アップロード / 再帰コピーで現実に踏む。

正しい書き方は既に同じリポジトリにある:
[`rag_event_worker.rs:72`](../../apps/backend-rs/src/workers/rag_event_worker.rs#L72),
[`thumbnail_worker.rs:133`](../../apps/backend-rs/src/workers/thumbnail_worker.rs#L133),
[`photo_preview_worker.rs:204`](../../apps/backend-rs/src/workers/photo_preview_worker.rs#L204) は
`Lagged` を `continue` している。SSE 側（`BroadcastStream` + `filter_map`）も問題ない。

### ✅ C-2. `thumbnail_worker` が `FileDeleted` を購読していない

> **対応 (2026-09-12)**: `FileDeleted { file_uuid: Some }` で（uuid が他 inode から参照されていなければ）`remove_cached_thumbnails` を呼ぶ。

[`thumbnail_worker.rs:141`](../../apps/backend-rs/src/workers/thumbnail_worker.rs#L141) は
`FileCreated` / `FileModified` のみ。削除されたファイルのサムネイルキャッシュが残る。
（uuid キーなので誤配信は無いが、消えない）

### ✅ C-3. ディレクトリ rename/move で配下の RAG `path` が stale（既知・文書化済み）

> **対応 (2026-09-12)**: **仕様として確定**: 同名移動・ディレクトリ移動は Qdrant の `path` payload を更新しない（GPU パイプライン全体の再実行を避けるため。`rag_event_worker.rs` の doc comment のとおり）。B-2 で「共有 uuid の片方削除」も同じ扱い（生存側の path は再インデックスしない）に揃えた。payload だけ書き換える軽量タスク `rag_repath` は未実装の改善候補。

[`rag_event_worker.rs:24-26`](../../apps/backend-rs/src/workers/rag_event_worker.rs#L24-L26) の
doc comment が自認済み。`Renamed` は**名前が変わったときだけ**再インデックスするので、
ディレクトリ移動では配下の `path` メタデータが Qdrant に古いまま残る。
写真側は `AssetsMoved` で対応済み（[`photo_event_worker.rs:61`](../../apps/backend-rs/src/workers/photo_event_worker.rs#L61)）。

### ✅ C-4. ディレクトリ削除のイベント型が経路によって違う

> **対応 (2026-09-12)**: `api/files.rs` と `ai_chat/operations.rs` のディレクトリ削除を `DirectoryDeleted` に統一。

- FUSE `rmdir` → `DirectoryDeleted`（[`dir.rs:343`](../../apps/backend-rs/src/vfs/dir.rs#L343)）
- WebDAV DELETE → `DirectoryDeleted`（[`webdav.rs:1577`](../../apps/backend-rs/src/api/webdav.rs#L1577)）
- Web API DELETE → **`FileDeleted`**（[`api/files.rs:2405`](../../apps/backend-rs/src/api/files.rs#L2405)、`file_uuid: None`）

`DirectoryDeleted` を見る購読者が将来増えたときに Web API 経路だけ漏れる。

---

## D. FUSE 単一スレッドを止めうる箇所

`fuser::mount2` は単一スレッドループなので、コールバック内のブロックは**マウント全体の停止**になる
（詳細は [`vfs-sqlite-busy.md` の「制約」](./vfs-sqlite-busy.md)）。

### ✅ D-1. `setlk(sleep=true)` がブロッキング `F_OFD_SETLKW` を直接呼ぶ

> **対応 (2026-09-12)**: `sleep` のときは fd を `dup` してヘルパースレッドで `F_OFD_SETLKW` を待ち、そこから reply する（OFD ロックは open file description に付くので dup でも同じロック）。ディスパッチスレッドはブロックしない。

[`vfs/lock.rs:88`](../../apps/backend-rs/src/vfs/lock.rs#L88)。`cmd = 38` (`F_OFD_SETLKW`) を
コールバック内で同期実行する。競合するロックがあると**`/mnt/rag` 全体が固まる**。
FUSE のプロトコルとしては「ロック待ちのリクエストは保留して後で応答」が正しい。

### ✅ D-2. read / lookup ごとに audit ログを同期 INSERT する

> **対応 (2026-09-12)**: 監査は `VirtualFS` 内の有界キュー（65536 件、満杯時はドロップして計数）→ 専用スレッドが最大 512 件ずつ 1 トランザクションで INSERT（`MetadataStore::log_audit_batch` 追加）。加えて監査レベル設定 `FS_AUDIT_LEVEL` = off / write(既定) / all を追加（`settings_table`・`Config`・`ConfigStore`・`AppConfig`・`/config` API）。既定では lookup/open(RDONLY)/read/access を記録しない。read/write は per-chunk ではなくハンドルごとに 1 行。

[`vfs/fuse.rs`](../../apps/backend-rs/src/vfs/fuse.rs) は `lookup` / `open` / `read` / `write` /
`access` すべてで `log_action` を呼び、
[`metadata_store_sqlite.rs:1046`](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L1046) が
**write コネクションへ同期 INSERT** する。**読み取り 1 回ごとに 1 書き込み**。
`vfs-sqlite-busy.md` の `SQLITE_BUSY_SNAPSHOT` の主要な発生源でもある
（あの文書は dedup worker を競合相手として挙げているが、audit ログの方が桁違いに多い）。

### ✅ D-3. `write` ごとに `save_inode`（DB UPDATE）が走る

> **対応 (2026-09-12)**: `OpenedFile` にサイズを溜め、ハンドルごとに 1 秒に 1 回だけ `UPDATE inodes`。flush / fsync / release / fallocate、および同じ inode の getattr / lookup / setattr で強制フラッシュするので stat は常に正しいサイズを返す。

[`vfs/file.rs:487`](../../apps/backend-rs/src/vfs/file.rs#L487) の `update_content_metadata` は
FUSE write（既定 128KB）ごとに inode 行を UPDATE する。size/mtime は release まで遅延させられる。

---

## E. その他の実バグ

### ✅ E-1. `release` の早期 return が `reply.ok()` を飛ばして EIO を返す

> **対応 (2026-09-12)**: ベンチマークファイルはバックグラウンド処理だけをスキップし、必ず `reply.ok()` する。

[`vfs/file.rs:544-546`](../../apps/backend-rs/src/vfs/file.rs#L544-L546):

```rust
if inode_arc.name.starts_with(".noscan_benchmark") {
    return;   // ← reply を drop している
}
```

fuser 0.14 の `Drop for ReplyRaw`
（`reply.rs:92-101`）は未応答の reply を **EIO で返す**。つまりベンチマークファイルの
`close()` が必ず EIO になる。同時に `FileModified` もスキップされる。
`return` ではなく `reply.ok()` へ落とす必要がある。

### ✅ E-2. `rename` が `flags` を完全に無視する

> **対応 (2026-09-12)**: `RENAME_NOREPLACE` は既存時 `EEXIST`、`RENAME_EXCHANGE` / `RENAME_WHITEOUT` / 未知フラグは `EINVAL`。

[`vfs/file.rs:760`](../../apps/backend-rs/src/vfs/file.rs#L760) は `_flags: u32`。

- `RENAME_NOREPLACE` — 上書き禁止のはずが**黙って上書き**する。
  `renameat2` を排他生成に使うツール（git の一部経路、各種ロック実装）が誤動作する。
- `RENAME_EXCHANGE` — 2 つを入れ替えるはずが**片方を消して上書き**する。データ損失。

未対応なら `EINVAL` を返すのが正しい。

### ✅ E-3. `truncate` で size 不変のとき mtime を更新しない

> **対応 (2026-09-12)**: 同サイズでも mtime/ctime を更新し、`AttributesChanged` を送る。

[`vfs/attr.rs:141-143`](../../apps/backend-rs/src/vfs/attr.rs#L141-L143) は `inode.size == size` で
早期 return。POSIX では同サイズへの truncate でも mtime/ctime は更新される。

### ✅ E-4. `vfs/def.rs` の `increment_ref` / `decrement_ref` は死んだコード

> **対応 (2026-09-12)**: 削除。

[`def.rs:306-329`](../../apps/backend-rs/src/vfs/def.rs#L306-L329)。呼び出し元が 1 つも無い
（refcount は dedup worker と `remove_inode_data` が直接扱う）。
`save_metadata()` を「CRITICAL」とコメントしているが SQLite では no-op
（[`metadata_store_sqlite.rs:984`](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L984)）。
削除して構わない。

---

## 修正の優先順

1. **C-1**（3 行。写真/メディア機能が沈黙する事故を止める）
2. **E-1**, **E-2**（局所的な実バグ）
3. **A-1**, **A-2**（stale インデックスの主因）
4. **B-1**, **B-2**（dedup と RAG の整合。設計判断が必要）
5. **A-3**〜**A-6**, **C-2**〜**C-4**（規約の穴埋め）
6. **D-1**〜**D-3**（性能・可用性。`vfs-sqlite-busy.md` の (A)/(B) と一緒に）
7. **B-3**（copy-on-write。設計変更なので別提案として）

進捗はこのファイルのチェックボックスを 1 件直すごとに ✅ へ更新すること(先回りして付けない)。

## 実施記録 (2026-09-12)

全項目を実施（`FsEvent::AttributesChanged` を新設、FE の `useFsWatcher` / `FileExplorer` も対応）。B-1 / B-3 / B-4 は「dedup worker が配線されていない」という前提の誤りを訂正した上で、dedup を削除することで解消。SQLite 側は [`vfs-sqlite-busy.md`](./vfs-sqlite-busy.md) を参照。

同日の追記: 監査レベル `audit_level` は `AuditLevelHandle`（共有 AtomicU8）経由で `VirtualFS` と `PATCH /config` が共有し、Web UI（セキュリティ節の select）から再起動なしで切り替えられる。`rebuild_worker`（ミラー再構築）も `main.rs` から起動されておらず、blob の走査キーを `hash` から `blob_id`（`list_blob_ids`）に変えて動く形にしたが、配線はしていない（FUSE の `open()` 書き込みが mirrors[0] にしか行かない問題と一緒に扱うべき）。
