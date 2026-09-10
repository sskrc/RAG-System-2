# DB 再設計提案 (2026-09-06)

前提: **過去データの互換は考えない。** 既存の `metadata.db` / `runtime_metadata.db` は捨てて
新スキーマで作り直す。したがって ALTER 系の互換コードも全て削除対象。

対象: `apps/backend-rs/src/stores/*.rs` が同一ファイル `metadata.db` に作る全テーブル
(inode 系 11 表、photo 系 18 表、media 2 表、task 3 表、dedup 2 表。移行専用の `photo_roots` / `*_migrated` は除く) と `system_config.db` の `config`。
先行レビュー (`db-design-review-2026-09-06.md`、全項目解決済みのため削除) の個別指摘は既に修正済み。本書はその上位にある
「設計そのものが理にかなっているか」の判定と、互換を捨てた場合の到達形。

## 結論

**部分的に合理的、構造としては不合理。** 個々の表 (特に photo 系の制約設計、task_queue) は良いが、
土台の 3 点が破綻している。

| # | 問題 | 何が起きているか | 判定 |
|---|------|------------------|------|
| A | Inode を「子・ACL・xattr・可視性キャッシュを抱えた 1 ドキュメント」として扱い、それを正規化表に読み書きしている | `get_inode` 1 回 = 最大 5 クエリ。ディレクトリ一覧 = 1 + 子数 × 5 クエリ。`save_inode` は acls/xattrs/visibility_cache を毎回 DELETE→INSERT。階層は `inodes.parent_id/name` と `dir_entries` の二重管理でハードリンク時に乖離 | **不合理**。読み書きの主経路が O(N) クエリ |
| B | 識別子 (`ino` / `file_uuid` / `content_hash`) の意味が層ごとに違う | `file_uuid` は「ファイルなら保存 uuid、symlink なら target パス」の多重用途。dedup は uuid を複数 inode で共有する前提、media_metadata/photo_assets は uuid 固有前提。`photo_assets.ino` には索引なし | **不合理**。何が主キーか決まっていない |
| C | 5 つのストア構造体が同じ DB ファイルを別コネクションで開き、各自 `CREATE IF NOT EXISTS` + 列追加で進化 | スキーマ版なし、`foreign_keys` は 5 コネクション中 2 つだけ ON、表間 FK は宣言できない。photo_roots 撤去の互換ロジック 130 行 + テスト 120 行が残る | **不合理**。1 DB を 1 か所で定義すべき |
| D | photo_assets と media_metadata の 23 列重複 | EXIF・寸法・GPS・カメラ列が両表に同じ型で存在し、写真側は媒体側からコピー | 不合理 (A〜C を直すなら同時に解消できる) |
| E | 型と単位の不揃い | 時刻が ns / 秒 / ISO 文字列 / ローカル時刻文字列 / `strftime` の 5 通り。数値 EXIF が TEXT。enum 状態列に CHECK なし | 中 |
| — | photo 系の制約 (多対 1 の PK+UNIQUE、式索引、CHECK)、task_queue の claim 索引、WAL、読み取りコネクション分離、`api/db.rs` の immutable 開き方 | 問題なし | 良い |

## A. 木構造の表現

### 現状
- `Inode` 構造体 (`common/inode.rs:40`) が `children: BTreeMap`、`acl`、`xattrs`、`visible_users` を全て持つ。
- `get_inode` (`metadata_store_sqlite.rs:378-`) は inodes → xattrs → acls → visibility_cache → (dir なら) dir_entries の順に最大 5 文。
- `get_children_metadata` は trait の既定実装 (`common/metadata.rs:195`) で `get_inode` を子ごとに呼ぶ。
  1000 件のディレクトリ一覧 ≈ 5000 クエリ。
- `save_inode` は acls / xattrs / visibility_cache を無条件で DELETE→INSERT (`:648-680`)。
  dir_entries だけ差分化済み。
- `util::get_full_path` は祖先を 1 段ずつ `get_inode` する。祖先がディレクトリなので各段で子リストも読む。
- `inodes.parent_id/name` と `dir_entries` が同じ事実を二重に持ち、ハードリンク (`vfs/link.rs`) で乖離する。
  `dir_entries.file_type` は常に 0、`acls.allow` は常に既定値 1 で、どちらも読む側がない。
- `visibility_cache` は「その配下に見えるものがある利用者」の件数キャッシュだが、`Inode` に載っているため
  ファイル 1 個の作成で祖先全部が `get_inode`→`save_inode` される (`vfs/def.rs:323-360`)。
- `rich_metadata TEXT` (抽出メタデータ JSON) が inodes 本体にあり、一覧でも毎回読まれる。

### 到達形
1. **`dir_entries` を唯一の正にする。** `inodes` から `parent_id` / `name` を撤去。
   ハードリンクは dir_entries の 2 行目で自然に表現され、`nlink` は `COUNT(*)` と一致する。
   `inodes` から `nlink` 列も外し、getattr 時に `COUNT(*) FROM dir_entries WHERE child_ino=?` で算出する
   (ディレクトリは 2 + 子ディレクトリ数の規約を Rust 側で組む)。
2. **`Inode` 構造体から `children` / `visible_users` を外す。** 子の列挙は `readdir(parent)`、
   名前解決は `lookup(parent, name)` を trait に追加し、いずれも 1 文の JOIN で返す。
3. **パスの実体化表 `inode_paths(path PK, ino)` を追加。** dir_entries の変更と同一トランザクションで
   維持し、ディレクトリ改名は配下の前置換 UPDATE 1 文。これで
   `get_full_path` は 1 文、photo の `virtual_path`、RAG のパス解決、audit の `path` が全て同じ正を使う
   (現在 photo_store が独自に持つ `rename_directory_prefix` はこの層に吸収)。
   **キーは `path` であって `ino` ではない**: ハードリンクされた inode はパスを 2 本持つので、`ino` を PK にすると
   項目 1 と矛盾する (第 2 回検証で判明)。`get_full_path` は `MIN(path)` を代表パスとして返す。
4. **acls / xattrs は個別 API に分離** (`set_acl`, `set_xattr`)。`save_inode` は inodes 1 行だけ書く。
5. **`visibility_cache` は `inode_visibility(ino, uid)` の集合表にし、ACL 変更時にだけ再帰 CTE で再計算。**
   `Inode` には載せない。読み側は `EXISTS (SELECT 1 FROM inode_visibility WHERE ino=? AND uid=?)`。
6. `rich_metadata` は `inode_rich_metadata(ino PK, json)` に分離して要求時のみ読む。
7. 死に列 (`dir_entries.file_type`, `acls.allow`) は削除。

## B. 識別子の意味

### 現状
- `ino` (u64、backend ごとに 2^48 の範囲、`storage/routing_metadata_store.rs:9`) = 木の中のノード。
- `file_uuid` = 保存実体の名前。ただし symlink では target パスを流用 (`inode.rs:49` のコメント)。
- `content_hash` = dedup が書く内容ハッシュ。`cas_blocks(hash PK, storage_uuid UNIQUE, ref_count)` が uuid を
  内容固有として複数 inode に共有させる設計 (ただし dedup worker は現在起動されていない)。
- `media_metadata(file_uuid PK, ino UNIQUE)`、`photo_assets(UNIQUE(file_uuid))` は uuid を inode 固有と仮定。
  `photo_assets.ino` は非索引で `DELETE ... WHERE ino` が全走査。

### 到達形
| 概念 | 表 | キー | 意味 |
|------|----|------|------|
| ノード | `inodes` | `ino` | 木の中の 1 エントリ。権限・時刻・種別 |
| 保存実体 | `blobs` | `blob_id` (uuid) | バイト列。`hash UNIQUE`、`size`、`ref_count`。dedup を使うなら hash で同一 blob を共有 |
| 内容に固有な情報 | `media_metadata`, `media_transcriptions` | `blob_id` | EXIF・寸法・書き起こしは内容の性質なので blob に付く |
| 木の位置に固有な情報 | `photo_assets`, `inode_paths`, `acls`, `shares` | `ino` | 同じ写真を 2 か所に置いても資産は 2 つ |

- `inodes.blob_id` → `blobs(blob_id)`、symlink は `inodes.symlink_target TEXT` に分離。
- `cas_blocks` は `blobs` に吸収 (dedup を復活させないなら `hash` を NULL 許容にするだけ)。
- `photo_assets.file_uuid UNIQUE` → `photo_assets.ino PRIMARY KEY` + `blob_id` 参照。
- `remove_inode_data` の参照カウント処理は `blobs.ref_count` を触る 1 か所に集約。

## C. 1 DB 1 定義

### 現状
- `main.rs:542-585`: `SqliteMetadataStore` / `PhotoStore` / `MediaMetadataStore` / `TaskQueueStore` /
  `SqliteDedupStatsStore` が同じ `db_paths[0]` を各自 `Connection::open`。
- PRAGMA が揃っていない: `foreign_keys = ON` は metadata と photo だけ。`cache_size` は metadata だけ。
- スキーマ版なし。各ストアの `new()` が `CREATE TABLE IF NOT EXISTS` と `ensure_column` を並べる。
- `photo_store.rs:4010-4140` の `migrate_drop_photo_roots` と `:4915-5030` の互換テストは今回の前提では不要。
- `MultiplexedMetadataStore` (397 行) と `DedupStatsMultiplexed` (49 行) は呼び出し元 0 件。
- `main.rs:394-420` の "DB Redundancy Sync" は起動時に他プールへ db/wal/shm をファイルコピーするだけで、
  稼働中は同期されない。復旧用途に使えない複製を作っている。

### 到達形
1. `stores/db.rs` に **`Database` 構造体 1 つ**: ファイルを開く・PRAGMA を揃える・
   `PRAGMA user_version` 付きのマイグレーションを流す・書き込み 1 コネクション + 読み取りコネクションを配る。
   各ストアは `Arc<Database>` を受け取るだけで DDL を持たない。
2. スキーマは `stores/migrations/0001_init.sql` から始める番号付き SQL。今回は 0001 のみ。
   `schema.rs` の `ensure_column` 系と photo_roots 互換コード、その互換テストは削除。
3. `Multiplexed*` と "DB Redundancy Sync" を削除。冗長化が要件なら `VACUUM INTO` の定期スナップショット
   (または litestream) を別タスクで。
4. 同一ファイルなので **表間 FK を宣言する**: `photo_assets.ino → inodes`、`media_metadata.blob_id → blobs`、
   `shares.inode_id → inodes`。削除時の派生ファイル掃除は従来どおり FsEvent worker が担い、
   行の整合だけを FK CASCADE に任せる (ユーザー方針「副作用は FsEvent 駆動」と矛盾しない)。
   注意: backend が複数ある構成では photo 系表は backend 0 の DB にだけ存在し、他 backend の ino を
   参照するので、その構成では `photo_assets.ino` の FK は宣言できない。単一 backend 前提なら宣言する。

## D. photo_assets と media_metadata

### 現状
両表に同型で存在する 23 列: media_type, mime, extension, size, width, height, duration_ms, captured_at,
modified_at, gps_lat/lon/alt, place_label, full_address, postal_code, camera_make/model, lens_model,
iso, f_number, exposure_time, focal_length, orientation。加えて photo 側だけ `virtual_path`, `filename`。

### 到達形
- `photo_assets` は写真ドメイン固有の列だけにする:
  `ino PK, blob_id, extension, geocode_cache_key, image_embedding_model, image_embedding, perceptual_hash,
  has_faces, face_count, photo_index_status, photo_index_task_id, last_indexed_at, last_error,
  derivative_status, derivative_error, derivative_updated_at, created_at, updated_at`。
- 一覧・検索は `VIEW photo_asset_view AS SELECT ... FROM photo_assets a JOIN inodes i JOIN blobs b
  JOIN media_metadata m` で今の列名をそのまま提供する。`extension` は名前由来 (内容ではない) なので
  `photo_assets` 側に残す。現行 `ASSET_SELECT_COLUMNS` の `id` は `ino` に置き換わるため、
  `PhotoAsset.id` を参照する faces/clusters/albums の `*_asset_id` も `ino` (u64) に変わる。
  view の列は `a.*` ではなく明示列挙する (`a.*` だと `ino` が `ino:1` として重複する)。
- ディレクトリ絞り込みは `inode_paths.path` に対する範囲条件
  `EXISTS (SELECT 1 FROM inode_paths p WHERE p.ino = a.ino AND p.path >= ?||'/' AND p.path < ?||'0')`
  ('0' は '/' の次の文字) にして PK 索引を使う (EXPLAIN QUERY PLAN で `SEARCH ... USING COVERING INDEX` を確認済み)。
  現在の `virtual_path LIKE ?||'/%'` は既定の大文字小文字無視 LIKE のため索引を使えない (`SCAN` になる)。
- `photo_user_index_dir_rules(uid, path)` はパス文字列キーで改名に追従しない。`(uid, ino)` にする。

## E. 型・単位の規約

| 項目 | 現状 | 規約 |
|------|------|------|
| 時刻 | inodes: ns INTEGER / audit, shares, photo, task: 秒 INTEGER / `captured_at` ISO TEXT / `dedup_events.timestamp` ローカル時刻 TEXT / `published_pages` `strftime` | FUSE が要る inodes だけ `*_ns INTEGER`。他は全て `*_at INTEGER` (UTC 秒)。`captured_at` も INTEGER にし、元文字列が要るなら `media_metadata.raw_metadata` にある |
| 数値 EXIF | `iso`, `f_number`, `exposure_time`, `focal_length` が TEXT | REAL (露光時間は秒の REAL)。範囲検索・ソート可能に |
| 真偽 | `BOOLEAN` と `INTEGER` 混在 | `INTEGER NOT NULL CHECK (x IN (0,1))` に統一 |
| 状態 | `status TEXT` に CHECK なし (task_queue, photo_index_status, derivative_status, similarity, cluster) | `CHECK (status IN (...))` を付ける。Rust の enum と 1 対 1。コード上の実値は `photo_index_status` = metadata/queued/ready/error/skipped、`derivative_status` = pending/ready/error (`generating` は未使用) |
| 種別 | `inodes.kind INTEGER` のマジックナンバー (0〜6) | `CHECK (kind BETWEEN 0 AND 6)` とコメント、または TEXT enum |
| ACL 権限 | `format!("{:?}", permission)` の Debug 表現 (`Read`/`Write`/…) をそのまま保存 (`metadata_store_sqlite.rs:664`)。enum 名を変えると既存行が読めなくなる | 明示的な `as_str()`/`from_str()` と小文字固定値、CHECK で列挙 |
| id | `AUTOINCREMENT` を多用 | 再利用が問題になる `audit_logs` 以外は `INTEGER PRIMARY KEY` のみ |

## F. 小さい表の整理

- key-value 表が 5 つ: `config` (system_config.db)、`system_params`、`system_stats`、`dedup_stats_global`、
  `photo_user_index_settings`。`config` は起動前に読む別ファイルなので残す。
  `system_params` + `system_stats` は `system_kv(key PK, value TEXT)` 1 表に。
  `next_inode` カウンタ (`system_stats`) は `next_inode()` が毎回 `MAX(id)` を取っており、
  `RoutingMetadataStore` の範囲割当と合わせて専用表 `inode_sequence(backend INTEGER PK, next INTEGER)` にする。
- `shares.inode_id NOT NULL` をアルバム共有で `ROOT_INODE` 固定にして流用している (`api/shares.rs:293`)。
  `inode_id INTEGER NULL` + `CHECK ((inode_id IS NOT NULL) <> (photo_album_id IS NOT NULL))`。
- dedup: `cas_blocks` は B の `blobs` に吸収。`dedup_stats_global` / `dedup_events` は worker が起動されて
  いないので、復活させる判断がなければ表・ストア・`DedupStatsStore` trait ごと削除。
- `FileAuditStore` (`stores/audit_store.rs`) は呼び出し元 0 件。削除。
- 埋め込み (`photo_assets.image_embedding`, `photo_asset_faces.embedding`, `photo_face_clusters.embedding`)
  は BLOB を Rust 側でコサイン計算 (`photo_store.rs:3913`)。個人規模 (〜10 万枚) では問題ないが、
  超えるなら `sqlite-vec` を同じファイルに載せる。今回の範囲外。

## 提案スキーマ (中核部分の DDL 草案)

```sql
PRAGMA user_version = 1;
PRAGMA foreign_keys = ON;   -- Database が全コネクションで設定

CREATE TABLE blobs (
    blob_id     TEXT PRIMARY KEY,               -- 保存実体の uuid
    hash        TEXT UNIQUE,                    -- dedup 未使用なら NULL
    size        INTEGER NOT NULL,
    ref_count   INTEGER NOT NULL DEFAULT 1,
    created_at  INTEGER NOT NULL
);

CREATE TABLE inodes (
    ino             INTEGER PRIMARY KEY,
    kind            INTEGER NOT NULL CHECK (kind BETWEEN 0 AND 6), -- kind_to_int と同じ 7 種
    mode            INTEGER NOT NULL,
    uid             INTEGER NOT NULL,
    gid             INTEGER NOT NULL,
    size            INTEGER NOT NULL DEFAULT 0,
    atime_ns        INTEGER NOT NULL,
    mtime_ns        INTEGER NOT NULL,
    ctime_ns        INTEGER NOT NULL,
    crtime_ns       INTEGER NOT NULL,           -- nlink は dir_entries の COUNT(*) で算出
    blob_id         TEXT REFERENCES blobs(blob_id),
    symlink_target  TEXT,
    inline_data     BLOB,
    acl_inherit     INTEGER NOT NULL DEFAULT 0 CHECK (acl_inherit IN (0,1)),
    acl_inherit_owner INTEGER NOT NULL DEFAULT 0 CHECK (acl_inherit_owner IN (0,1)),
    CHECK ((kind = 2) = (symlink_target IS NOT NULL))
);
CREATE INDEX idx_inodes_blob ON inodes(blob_id);

CREATE TABLE dir_entries (                      -- 階層の唯一の正
    parent_ino  INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    name        TEXT    NOT NULL,
    child_ino   INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    PRIMARY KEY (parent_ino, name)
) WITHOUT ROWID;
CREATE INDEX idx_dir_entries_child ON dir_entries(child_ino);

CREATE TABLE inode_paths (                      -- 実体化パス。dir_entries と同一 tx で維持
    path  TEXT    PRIMARY KEY,                  -- ハードリンクは同じ ino に複数行
    ino   INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX idx_inode_paths_ino ON inode_paths(ino);

CREATE TABLE acls (
    ino        INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    principal  TEXT    NOT NULL,
    permission TEXT    NOT NULL CHECK (permission IN ('read','write','delete','admin','execute')),
    PRIMARY KEY (ino, principal, permission)
) WITHOUT ROWID;
CREATE INDEX idx_acls_principal ON acls(principal, permission);

CREATE TABLE inode_visibility (                 -- 旧 visibility_cache。ACL 変更時のみ再計算
    ino  INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    uid  INTEGER NOT NULL,
    PRIMARY KEY (ino, uid)
) WITHOUT ROWID;

CREATE TABLE xattrs (
    ino   INTEGER NOT NULL REFERENCES inodes(ino) ON DELETE CASCADE,
    name  TEXT NOT NULL,
    value BLOB,
    PRIMARY KEY (ino, name)
) WITHOUT ROWID;

CREATE TABLE inode_rich_metadata (
    ino  INTEGER PRIMARY KEY REFERENCES inodes(ino) ON DELETE CASCADE,
    json TEXT NOT NULL
);

CREATE TABLE media_metadata (                   -- 内容固有 → blob キー
    blob_id      TEXT PRIMARY KEY REFERENCES blobs(blob_id) ON DELETE CASCADE,
    media_type   TEXT NOT NULL,                 -- 値集合は media_types.rs から CHECK を生成
    mime         TEXT,
    width        INTEGER, height INTEGER, duration_ms INTEGER,
    captured_at  INTEGER,                       -- UTC 秒
    gps_lat REAL, gps_lon REAL, gps_alt REAL,
    place_label TEXT, full_address TEXT, postal_code TEXT,
    camera_make TEXT, camera_model TEXT, lens_model TEXT,
    iso REAL, f_number REAL, exposure_time REAL, focal_length REAL,
    orientation  INTEGER,
    raw_metadata TEXT,
    extracted_at INTEGER, updated_at INTEGER NOT NULL
);
CREATE INDEX idx_media_capture ON media_metadata(captured_at DESC);
CREATE INDEX idx_media_camera  ON media_metadata(camera_make, camera_model, lens_model);

CREATE TABLE media_transcriptions (
    blob_id TEXT PRIMARY KEY REFERENCES blobs(blob_id) ON DELETE CASCADE,
    transcription_json TEXT NOT NULL
);

CREATE TABLE photo_assets (                     -- 木の位置固有 → ino キー、写真固有列のみ
    ino                  INTEGER PRIMARY KEY REFERENCES inodes(ino) ON DELETE CASCADE,
    blob_id              TEXT NOT NULL REFERENCES blobs(blob_id),
    extension            TEXT NOT NULL,         -- 名前由来なので photo 側
    geocode_cache_key    TEXT,
    image_embedding_model TEXT, image_embedding BLOB,
    perceptual_hash      TEXT,
    has_faces            INTEGER NOT NULL DEFAULT 0 CHECK (has_faces IN (0,1)),
    face_count           INTEGER NOT NULL DEFAULT 0,
    photo_index_status   TEXT NOT NULL DEFAULT 'metadata'
                         CHECK (photo_index_status IN ('metadata','queued','ready','error','skipped')),
    photo_index_task_id  TEXT,
    last_indexed_at INTEGER, last_error TEXT,
    derivative_status    TEXT NOT NULL DEFAULT 'pending'
                         CHECK (derivative_status IN ('pending','ready','error')),
    derivative_error TEXT, derivative_updated_at INTEGER,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX idx_photo_assets_phash   ON photo_assets(perceptual_hash);
CREATE INDEX idx_photo_assets_status  ON photo_assets(photo_index_status);
CREATE INDEX idx_photo_assets_geocode ON photo_assets(geocode_cache_key);

CREATE VIEW photo_asset_view AS                 -- 既存 ASSET_SELECT_COLUMNS の列名を維持 (id → ino)
SELECT a.ino, a.blob_id AS file_uuid,
       (SELECT MIN(path) FROM inode_paths p WHERE p.ino = a.ino) AS virtual_path,  -- 代表パス
       (SELECT MIN(name) FROM dir_entries d WHERE d.child_ino = a.ino) AS filename,
       m.media_type, m.mime, a.extension, b.size, m.width, m.height, m.duration_ms, m.captured_at,
       i.mtime_ns / 1000000000 AS modified_at,
       m.gps_lat, m.gps_lon, m.gps_alt, m.place_label, m.full_address, m.postal_code,
       m.camera_make, m.camera_model, m.lens_model, m.iso, m.f_number, m.exposure_time,
       m.focal_length, m.orientation,
       a.geocode_cache_key, a.image_embedding_model, a.image_embedding, a.perceptual_hash,
       a.has_faces, a.face_count, a.photo_index_status, a.photo_index_task_id,
       a.last_indexed_at, a.last_error, a.derivative_status, a.derivative_error,
       a.derivative_updated_at, a.created_at, a.updated_at
FROM photo_assets a
JOIN inodes i        ON i.ino = a.ino
JOIN blobs b         ON b.blob_id = a.blob_id
LEFT JOIN media_metadata m ON m.blob_id = a.blob_id;

-- photo_albums は shares より前に定義する (SQLite は DML 時まで FK 解決を遅らせるが、0001_init.sql では順序を守る)
CREATE TABLE shares (
    token          TEXT PRIMARY KEY,
    inode_id       INTEGER REFERENCES inodes(ino) ON DELETE CASCADE,
    photo_album_id INTEGER REFERENCES photo_albums(id) ON DELETE CASCADE,
    password_hash TEXT, expires_at INTEGER,
    created_at INTEGER NOT NULL, created_by INTEGER NOT NULL,
    allow_write      INTEGER NOT NULL DEFAULT 0 CHECK (allow_write IN (0,1)),
    allow_photo_mode INTEGER NOT NULL DEFAULT 0 CHECK (allow_photo_mode IN (0,1)),
    CHECK ((inode_id IS NOT NULL) <> (photo_album_id IS NOT NULL))
);
```

photo の人物・類似・アルバム系 (`photo_face_clusters` 以下 13 表) と `task_queue` / `queue_slots` /
`task_results` は現行 DDL のまま、`status` に CHECK を足すだけでよい。
(`photo_face_clusters` の `representative_asset_id` 等は `photo_assets.id` → `ino` への型変更が伴う。)

## 実施順 (互換不要なので各段は DB 削除→再作成で進める)

| 段 | 内容 | 主な変更箇所 | 目安 |
|----|------|--------------|------|
| 1 | `Database` + 番号付きマイグレーション。互換コード (`schema.rs` の ensure 系、photo_roots 移行、`Multiplexed*`、Redundancy Sync、`FileAuditStore`) の削除 | `stores/db.rs` 新設、`main.rs`、5 ストアの `new()` | 1 日 |
| 2 | 木構造の再設計 (A): `dir_entries` 単一正、`Inode` から children/visible_users を外す、`readdir`/`lookup`/`inode_paths`、acl/xattr 個別 API、`inode_visibility` | `common/inode.rs`, `common/metadata.rs`, `metadata_store_sqlite.rs`, `vfs/*`, `util::get_full_path`, `routing_metadata_store.rs`, `local_fs_backend.rs` | 3〜4 日。最大の変更 |
| 3 | 識別子 (B) + 表統合 (D): `blobs`、`symlink_target`、media を blob キー、photo_assets を ino キーに痩身、`photo_asset_view` | `media_metadata.rs`, `photo_store.rs`, `object_storage_backend.rs`, `dedup_worker.rs`, `api/photos.rs` | 2 日 |
| 4 | 型規約 (E) + 小表整理 (F): 時刻 INTEGER 化、EXIF REAL 化、CHECK、`shares` NULL 許容、`system_kv`、dir_rules を ino キー | 各ストア、`api/media_meta.rs`、フロントの日時パース | 1 日 |
| 5 | (任意) 埋め込みの `sqlite-vec` 化、dedup 復活可否の判断 | — | 判断待ち |

段 2 が完了すると、ディレクトリ一覧は 1 文、パス解決は 1 文、ファイル 1 個の作成で書かれる行は
inodes 1 + dir_entries 1 + inode_paths 1 になる (現在は祖先ディレクトリ数 × (inodes + acls + xattrs + visibility) 行)。

## 触らない判断をしたもの
- `system_config.db` の `config` 表: 起動前に読む必要があるため別ファイルのまま。
- `task_queue` 系: 設計は妥当。`payload TEXT` (JSON) も用途に合う。
- `photo_geocode_cache`, `photo_albums`, `photo_person_*`: 制約設計が適切。
- Qdrant と RDB の役割分担 (本文は Qdrant、時刻付きチャンクは RDB): 既存方針どおり。

## 第 2 回検証 (2026-09-06、コード照合と sqlite3 実行による)

事実主張はコードと一致 (get_inode 5 文、save_inode の無条件 DELETE→INSERT、file_type 常時 0、acls.allow 不読、
photo_assets.ino 非索引、foreign_keys は 2 ストアのみ、Multiplexed*/FileAuditStore 呼び出し元 0、dedup worker 未起動、
時刻 5 単位、`format!("{:?}")` 保存、shares の ROOT_INODE 流用、next_inode の MAX(id)、dir_rules の改名非追従)。
以下を本文に反映した。

| # | 指摘 | 反映 |
|---|------|------|
| 1 | `inode_paths(ino PK)` はハードリンク (dir_entries 2 行) と矛盾。sqlite3 で 2 本目が UNIQUE 違反 | `path PK` + `ino` 索引に変更。代表パスは `MIN(path)` |
| 2 | `photo_asset_view` に `id` と `extension` が無く `map_asset` が壊れる。`a.*` で `ino:1` 重複列 | `extension` を photo_assets に残し view に載せる。列は明示列挙。`id → ino` の波及を D に明記 |
| 3 | photo 系は 17 ではなく 18 表、重複列は 24 ではなく 23 | 数値修正 |
| 4 | `derivative_status` の `generating` は未使用。`photo_index_status` の実値集合が未記載 | CHECK を実値 (pending/ready/error、metadata/queued/ready/error/skipped) に固定 |
| 5 | 行番号ずれ: Redundancy Sync は main.rs:394-、routing_metadata_store.rs は storage/ 配下 | 修正 |
| 6 | 提案 inodes から nlink を落とす影響が未記載 | COUNT(*) 算出と規約を A に追記 |
| 7 | DDL 内で shares が未定義の photo_albums を参照 | 0001_init.sql での定義順を注記 |

範囲条件と LIKE の索引利用差は EXPLAIN QUERY PLAN で確認 (範囲: COVERING INDEX / LIKE: SCAN)。
提案 DDL 全体は sqlite3 でエラーなく作成でき、symlink の CHECK は意図どおり動作した。

## 実装進捗 (着手順 = 実施順表)

段ごとに完了した項目に ✅ を付ける。先書き禁止。

### 段 1: Database + マイグレーション + 互換コード削除 (2026-09-06 完了)
- [x] ✅ `stores/db.rs`: `Database` 構造体 (open / PRAGMA 統一 / `user_version` マイグレーション / `open_connection` / `open_reader`)。
      `user_version = 0` なのに表がある旧 DB は `LegacySchema` エラーで起動を止める (互換パッチはしない)
- [x] ✅ `stores/migrations/0001_init.sql`: 現行 5 ストア全 37 表 + 索引を 1 ファイルに。`ensure_column` で足していた列は CREATE に畳み込み。
      `idx_photo_assets_ino` を追加 (B 節の指摘、コード変更不要)
- [x] ✅ 5 ストアの `new()` は `Arc<Database>` を受け取り DDL を持たない。段 1 では各ストアが `open_connection()` で
      従来どおり専用コネクションを持つ (photo の重い読みが FS 書き込みを塞がないよう、共有 writer への集約は読み経路分離と同時に段 2 で行う)。
      `SqliteMetadataStore` の読み取り専用コネクションは `open_reader()` 経由で常時有効 (Option 撤去)
- [x] ✅ `schema.rs` 削除、`migrate_drop_photo_roots` (130 行) と互換テスト `migrates_legacy_root_id_schema` (120 行) 削除
- [x] ✅ `metadata_store_multiplexed.rs` / `dedup_stats_multiplexed.rs` / `audit_store.rs` 削除、`lib.rs` の再輸出も整理
- [x] ✅ `main.rs` の "DB Redundancy Sync" 削除。`open_database()` でパスごとに 1 `Database` を開き、backend 0 の DB を runtime ストア群と共有
- [x] ✅ `cargo check` 警告 0、`cargo test --lib stores::` 43 件通過 (テストは `:memory:` の代わりに `Database::open_temp()`)
- 備考: backend が複数ある構成では backend 1 以降の DB にも photo/media/task 表が (空で) 作られる。無害だが、気になるなら段 5 で分割を検討

### 段 2: 木構造 (A) (2026-09-06 完了)
- [x] ✅ `inodes` から parent_id/name/nlink 撤去、`dir_entries(parent_ino, name, child_ino)` を単一正に、`inode_paths(path PK, ino)` 実体化、
      `acls.permission` は小文字 + CHECK (`Permission::as_str/parse`)、`acls.allow` / `dir_entries.file_type` 削除、時刻列は `*_ns`
- [x] ✅ `Inode` から `children` / `visible_users` を撤去。`parent_id` / `name` / `nlink` は **派生フィールド** (dir_entries の先頭リンクから算出、
      `save_inode` は書かない)。ディレクトリの nlink は btrfs 同様 1 固定
- [x] ✅ trait に `lookup` / `readdir` / `link_child` / `unlink_child` / `rename_entry` / `get_path` を追加。
      SQLite 実装は各 1 トランザクション (rename は `inode_paths` の前置換 UPDATE 1 文、自分の配下への移動は拒否)。
      `get_children_metadata` は entry 読み + inodes/acls/xattrs の IN 句 3 文で N に依存しない。`get_inodes` もバルク化
- [x] ✅ `save_inode` は inodes 1 行 + acls/xattrs の**差分**のみ書く (無条件 DELETE→INSERT を廃止)。個別 API 化 (`set_acl` 等) は
      呼び出し側 30 箇所の改修コストに対して利得が薄いため見送り
- [x] ✅ `visibility_cache` (件数) → `inode_visibility(ino, principal)` 集合表。`refresh_visibility(from)` が from から祖先方向に
      再計算し、集合が変わらなくなったら停止 (`rebuild_visibility` は深さ順の全再計算)。`Inode::is_visible` は直接可視のみ、
      ゴースト到達は `VirtualFS::is_visible` / `api::util::check_visible` がディレクトリに限って `is_visible_via_descendants` を照会
- [x] ✅ `rich_metadata` → `inode_rich_metadata(ino PK, json)`。trait `get_rich_metadata` / `set_rich_metadata`。一覧では読まれない
- [x] ✅ vfs (dir/link/file/attr/xattr/def)、api (files/webdav/pages/shares/upload/system/photos/util)、ai_chat、workers、
      storage (object/local/gdrive/routing) を新 API に追従。`JsonMetadataStore` は削除しテストは SQLite へ移植
- [x] ✅ 副産物の修正: unlink がハードリンク残存時に inode を消していた問題 (nlink>1 なら残す)、rename が既存ターゲットを
      ハードリンク考慮なしに消していた問題、rename での自分の配下への移動を拒否
- [x] ✅ アルバム共有の仮想ディレクトリ (`shares.rs`) は `children` を持てなくなったため、`ino = 1<<62 + album_id` の番兵 + `share_children()`
      で photo_store から都度列挙する方式に変更
- [x] ✅ `cargo check` 警告 0、`cargo test --lib` 184 件通過 (新規テスト: ツリー導出・ハードリンク・rename 前置換・可視性伝播/撤回・rich_metadata)
- 備考: 段 1 で先送りした「共有 writer 1 本」は未実施。段 2 で読み経路は `open_reader()` に分離済みなので、段 4 で各ストアの
  書き込みを `Database::writer()` に寄せるか判断する

### 段 3: 識別子 (B) + 表統合 (D) (2026-09-06 完了)
- [x] ✅ `blobs(blob_id PK, hash UNIQUE NULL, size, ref_count, created_at)` を新設し `cas_blocks` を吸収。`inodes.blob_id → blobs` FK。
      `save_inode` が blob 行を upsert し、`remove_inode` は最後の参照が消えた blob を削除 (media 行は CASCADE で消える)。
      CAS API (`get/set/remove_cas_uuid`, `*_ref_count`, `get_cas_blocks`) は `blobs.hash` / `blobs.ref_count` 上で動く
- [x] ✅ `inodes.symlink_target` を分離 (`CHECK ((kind = 2) = (symlink_target IS NOT NULL))`)。`Inode.symlink_target` フィールド追加、
      `file_uuid` は blob id 専用に。Rust 側のフィールド名 `file_uuid` は 531 箇所の改名コストに見合わないため維持 (doc コメントで blob id と明記)
- [x] ✅ `media_metadata` / `media_transcriptions` を `blob_id PK` に (ino 列撤去、`blobs` への FK CASCADE)。`MediaMetadata.ino` は
      `MIN(ino) FROM inodes WHERE blob_id` の派生。transcription は内容の性質なので inode 差し替えでは消えず、blob 消滅で消える
- [x] ✅ `photo_assets` を `ino PK` + 写真固有 17 列に痩身 (`extension` は名前由来なので残す)。EXIF/寸法/場所は `media_metadata`、
      パス/名前は `inode_paths` / `dir_entries` から `photo_asset_view` が合成 (`id` 列 = ino)。`ASSET_SELECT_COLUMNS` はそのまま、
      `asset_select_sql` と 3 箇所の JOIN を view に差し替えるだけで読み側は無変更。`*_asset_id` FK は `photo_assets(ino)` へ
- [x] ✅ `rename_directory_prefix` と photo_event_worker の前置換処理を削除 (パスは派生)。`AssetsMoved` イベントは
      `count_assets_under_path` (inode_paths の範囲条件) で件数だけ報告
- [x] ✅ ディレクトリ絞り込みを `EXISTS (... inode_paths p WHERE p.ino = photo_asset_view.ino AND (p.path = ? OR range))` に変更。
      ジオコーディング結果の反映先は `media_metadata` のみ (photo 側の重複列は消滅)。`update_asset_orientation` も media 側へ
- [x] ✅ photo_store のテストは inode + media + photo の 3 ストアを同一 DB で組む `Fixture::seed` に移行 (14 テスト)。
      `cargo check` 警告 0、`cargo test --lib` 185 件通過
- 判断: `photo_assets.ino` / `media_metadata` から `inodes` / `blobs` への **表間 FK は宣言しない**。ルーティング層が複数 backend 構成で
  合成するグローバル ino はこの DB の `inodes` に存在しないため (提案書 C-4 の注意事項がそのまま当たる)。view は LEFT JOIN なので
  他 backend の資産もパス空文字で列挙は続く。単一 backend 構成が前提である旨を段 5 で再確認する
- 副産物の修正: FUSE unlink / rename 置換で `remove_inode` を `remove_inode_data` より先に呼んでいたため物理ファイルが消えなかった順序を修正

### 段 4: 型規約 (E) + 小表 (F) (2026-09-06 完了)
- [x] ✅ `media_metadata.captured_at` を UTC 秒 INTEGER に (EXIF は無タイムゾーンなので UTC 扱いで往復一致)。`iso` / `f_number` /
      `exposure_time` (秒) / `focal_length` (mm) を REAL に。API/抽出器との相互変換は新モジュール `common/media_values.rs`
      (`capture_epoch` / `capture_text` / `exif_number` / `format_*`) に集約し、`MediaMetadata` / `PhotoAsset` の API 型は文字列のまま
      (フロントの `MediaInfoSheet` は文字列前提のため契約を変えない)。日付フィルタは epoch 境界に変換、ORDER BY の `strftime` 変換は不要になった
- [x] ✅ `dedup_events.timestamp` をローカル時刻文字列から UTC 秒 INTEGER に (読み出しは RFC3339)
- [x] ✅ CHECK 追加: `task_queue.status` (pending/running/waiting/failed)、`photo_face_clusters.status` (active/hidden)、
      `photo_similarity_groups.status` (pending/notified/accepted/dismissed)、`photo_asset_faces.manual_status`
      (none/moved/confirmed/ignored/not_a_face)、`shares.allow_*`、`photo_user_index_dir_rules.enabled`。
      `photo_person_clusters.relation` (primary/confirmed) はコード上の集合が狭いので保留
- [x] ✅ `AUTOINCREMENT` はログ表 (`audit_logs`, `dedup_events`) のみに残し photo 系 7 表は `INTEGER PRIMARY KEY`
- [x] ✅ `system_params` + `system_stats` → `system_kv(key, value)` と `inode_sequence(id=1, next)`。`next_inode()` の `MAX(ino)` は
      INTEGER PRIMARY KEY 上の 1 回の B-tree 降下なので O(1) として残す (明示 ino で保存する呼び出しへの保険)
- [x] ✅ `shares.inode_id` を NULL 許容にし `CHECK ((inode_id IS NOT NULL) <> (photo_album_id IS NOT NULL))`。`Share.inode_id: Option<u64>`、
      アルバム共有の `ROOT_INODE` 流用を廃止 (shares.rs / routing / sqlite の 15 箇所)
- [x] ✅ `photo_user_index_dir_rules` を `(uid, ino)` キーに。API はパスで受け取り `resolve_directory_ino` で ino に解決、読み出しは
      `inode_paths` からパスへ戻す。絞り込み SQL は `inode_paths` を JOIN
- [x] ✅ `cargo check` 警告 0、`cargo test --lib` 187 件通過 (新規: media_values の往復テスト、blob 追従、shares の CHECK)
- 保留 (段 5 判断待ち): dedup 系表と `DedupStatsStore` trait の削除可否、埋め込みの `sqlite-vec` 化、共有 writer への集約、
  多 backend 構成での photo/media view の前提確認

