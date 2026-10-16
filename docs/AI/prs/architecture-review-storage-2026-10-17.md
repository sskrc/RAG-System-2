# 木を 1 つのストアに、全体のデータを inodes につないだ (段 S8 の前半・S7、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 S8 の前半・S7a・S7b・S7c。
調査: [architecture-review-2026-10-10.md](../research/open/architecture-review-2026-10-10.md)。AR-2・AR-4・AR-21・AR-22 は本文から消し、AR-1・AR-3・AR-23 は残りだけに書き換えた。

木は、バックエンドごとのストアと、それを ino の区画で振り分ける Routing の 2 段に載っていた。写真・メディア・RAG の状態は「inode が別の DB にあるかもしれない」前提で、inodes を外部キーで指さず、合わない行を Rust で救っていた。木は 1 つの `TreeStore` になり、全体のデータは同じ DB の `inodes` を外部キーで指す。ファイルを消すと、関係する行が同じトランザクションで消える。

## 変えたこと

| 段 | AR | コミット | 何をしたか |
| --- | --- | --- | --- |
| S8 の前半 | 4・1〜3 の一部 | 862f0f49 | `MetadataStore` トレイト (74 メソッド・既定の実装 44)・Routing・`StorageBackend`・object/fs/gdrive のバックエンドを消し、木を `storage::tree::TreeStore`、中身を `storage::native::Native` の具体型にした。fs・gdrive の設定は起動時に記録して飛ばす |
| S7a | 21・22・23 の一部 | 9585d6bb | inodes に `uuid` (NOT NULL UNIQUE) を持たせ、`blobs` 表と inline のファイル (`blob_id`・`inline_data`・`StorageMode`・`InodeContent`) を消した。メディアの派生物は `inodes(uuid)` への外部キー。フロントの `storage_mode` の分岐 9 か所を消した |
| S7b | 2・1 の一部 | 44a84146 | 写真の資産・RAG の状態・写真の索引のフォルダの規則が inodes を外部キーで指す。写真の foreign 系 (別のバックエンドの写真を Rust で判じる経路) と `photo_assets.owner_uid`・`photo_assets.blob_id` を消した。消えた写真の通知は、inodes を消す前のトリガーが残す墓標から出す。メタデータ DB はデータディレクトリの `metadata/metadata.db` に固定し、設定の `db_connection` を消した |
| S7c | 21 | (この記録と同じコミット) | `Inode.file_uuid` を `String` にした (フロントの `Inode.file_uuid` も `string`)。uuid の無い inode を前提にした分岐 (AI チャットのツール・ワーカー・共有・ZIP・Native の open) を消し、`local_read` は uuid だけを受け取る。`save_inode_in` は uuid を作らず、空の uuid を断る。作る側 (VFS の `new_inode`・Native の取り込み・根の種) が振る |

## 判断したこと

- **S8 の前半を S7 より先にした。** スキーマを先に変えると、消すことが決まっている Routing と 3 つのバックエンドにも新しい列を通すことになる。先に木を 1 つにすれば、S7 はストア 1 つとその呼び手だけを直せばよい。
- **外部マウントは、戻すまで起動時に断る。** fs・gdrive を古い形のまま残すと、Routing と ino の区画も残る。段 S13・S14 で同じ木の中身の出どころとして戻すまで、設定は記録して飛ばす。消す前の挙動 (安全のための開き方・Drive の API の使い方・移す試験) は [external-mounts-old-backends-2026-10-17.md](../research/open/external-mounts-old-backends-2026-10-17.md) に控えた。
- **uuid は inode の名前で、変わらない。** 木の外 (URL・派生物・ベクトル・プールの blob) からファイルを指す名前を inode の列 1 つにした。保存の衝突で uuid を書き換えない。フォルダ・symlink・FIFO も uuid を持つ (URL で指せる)。blob を列挙するのは `kind = 0` の行だけ。
- **FUSE の作成でも、空の blob をその場で作る。** 方針の文書は「最初の書き込みで作る」としていたが、ファイルの inode には必ず blob がある、とした方が読み出しに例外が要らない。読み出しで blob が無いのは、大きさ 0 の特殊ファイルだけである。
- **写真の行は inode と一緒に消し、通知は墓標から出す。** 外部キーの連鎖で、写真・顔・フレーム・アルバムの項目・似た写真の項目・検索語 (FTS はトリガー) が、ファイルを消すトランザクションの中で消える。消えた写真が一覧と検索に残る間 (ワーカーのデバウンスの 2 秒) は無くなった。ただし、ストリームへの `AssetDeleted`・ベクトルの削除・誰に知らせるかは行が無いと決まらない。そこで `inodes` の BEFORE DELETE のトリガーが、写真の行があれば `photo_assets_removed` に uuid・拡張子・種類・顔の数を残す。ワーカーは `FileDeleted` の readers とパスと合わせて通知し、墓標を取る。イベントを取りこぼしても、追いつきの走査が墓標を見つける。
- **顔のクラスタの数え直しはトリガーにした。** 顔の行が消えると、そのクラスタの数と代表 (PA-121) を同じ文の中で直す。Rust の `recalculate_face_cluster` は、顔の移動と追加のときだけ呼ぶ。消える経路 (写真の削除・ファイルの削除・検出のやり直し) を全部 1 つの仕組みが受け持つ。
- **`FileDeleted` にパスを持たせた。** 写真のストリームは購読のフォルダで絞る。行が先に消えるので、パスはイベントが運ぶ。ブラウザには送らない (readers と同じ)。FileOps と FUSE の 3 か所が、消す前に親のパスから作る。
- **顔の切り抜きは blob と一緒に消す。** サムネイル・プレビュー・HEIC の写しは `delete_physical_file` が消していたが、顔の切り抜きだけはワーカーが行を読んで消していた。行が先に消えるので、blob と一緒に消す。
- **写真の owner は inode の uid を読む。** `photo_assets.owner_uid` は、別の DB の inode の持ち主を写しておくための列だった。同じ DB の inodes を引けば、chown がそのまま効き、`sync_asset_owner` も要らない (SD-25 の試験を chown で足した)。
- **メタデータ DB の場所は設定しない。** 相対のパスは最初のプールの中に解かれていて、そのプールがオフラインになると DB ごと見えなくなった。変換器と AI のユニットからは、データディレクトリごと隠れる。
- **uuid は作る側が振る。** S7a では `save_inode_in` が足りない uuid を作っていたが、型が `String` になったので、保存は空の uuid を断る。作らずに保存する経路が残っていれば、試験か dev で落ちる。アルバムの共有の根 (保存しない偽の inode) だけが空の uuid を持ち、公開の共有の対象として解くと「フォルダ」として 400 を返す (段 S16 で DTO にする)。
- **フォルダの大きさの表示を揃えた。** 一覧はフォルダの大きさを `storage_mode` が Object のときだけ出していた。値はいつも Object だったので、表示は変わらない。

## 段の途中で見つけて直したこと

- `get_transcription_by_ino` と、ino で派生物を消す SQL が `SELECT blob_id FROM inodes` を引いていた。列を消すと、SQLite は外側の表の `blob_id` に結び付けて、どの行にも一致する相関サブクエリとして黙って動いた (テストの 1 件が別の文字起こしを返して分かった)。`uuid` に直し、ほかに inodes と消した列を同じ文に書いた所が無いことを確かめた。
- 起動時の掃除 `remove_orphans` (消えたファイルの派生物を消す) は、外部キーの連鎖で要らなくなったので消した。写真の検索の追いつきの、孤児の検索語の掃除 (`delete_orphan_search_text`) も同じ。
- 解析の待ち行列にいる間に消えた写真は、入力の用意で ERROR を出し、再試行していた。写真の行が無ければ、debug で記録して再試行しない。
- 索引の ack が、消えたファイルの `rag_index_state` の行を作り直していた。inode があるときだけ書く。
- 写真の削除は、顔の無い写真にも `PeopleChanged` を出していた。顔があったときだけにした。

## dev で確かめたこと

- S8 の前半: 再起動して一覧・FUSE の読み書き・mkdir と `rm -r`・アップロードと削除。
- S7b: DB を作り直した (どのファイルにも属さない RAG の状態 2 行を捨てた。外部キーの違反 0。旧ファイルは `metadata.db.bak-s7b`)。dev の `FS_BACKENDS` から `db_connection` を消して起動し、DB の場所が `/srv/rag-data/metadata/metadata.db` と記録される。JPEG を 2 枚上げて、Web の削除と FUSE の `rm` で消すと、写真の行と検索語はその場で消え、墓標はワーカーが取り、ストリームに `asset_deleted` が出る。購読をそのフォルダで絞ると届き、別のフォルダで絞ると届かない。消えた写真の解析は ERROR を出さない。
- S7c: Web の mkdir・path 付きのアップロード・WebDAV の MKCOL と PUT・FUSE の mkdir・touch・echo で作ったものが、どれも uuid を持つ (空の uuid の行は 0)。
- S7a: DB を新しいスキーマで作り直した (inodes の uuid は旧 blob_id、無い 1 行は作った。どの blob にも属さない 20 行は捨てた。外部キーの違反 0。旧ファイルは `/srv/rag-data/metadata/metadata.db.bak-s7a`)。FUSE で `touch` した空のファイルが uuid と空の blob を持ち、Web から読める。`echo` の書き込み・`truncate` の縮めと伸ばし・`mknod` (FIFO と普通のファイル)・symlink・名前の変更。Web のアップロード (空と 3 バイト)、WebDAV の PUT と GET。写真の一覧 (796 件)・サムネイル・メディアの情報。
