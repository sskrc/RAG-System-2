# DB 設計レビュー (2026-09-06)

対象: `apps/backend-rs/src/stores/*.rs` の SQLite スキーマと、それを使うコード。
各項目は初回調査の指摘。コードを再読して検証した結果を「検証」欄に記す
(✅ 確認 / ⚠️ 条件付き・部分的に正しい / ❌ 誤り・撤回)。

## 優先度: 高

### 1. inodes.file_uuid にインデックスがない ✅
- 指摘: `inodes` の DDL に `file_uuid` の索引がなく、`get_inode_by_uuid` が毎回フルスキャン。
  uuid 経由の解決は API から多数呼ばれ、前段のメモリキャッシュもない。
- 検証: ✅ 確認。
  - `stores/metadata_store_sqlite.rs:31-51` の DDL、および `ALTER`/`CREATE INDEX` 追記部にも
    `file_uuid` の索引はない。リポジトリ全体 (`*.rs`/`*.sql`/`*.sh`) に `ON inodes(` は 0 件。
  - `get_inode_by_uuid` (同 444 行) は `SELECT id FROM inodes WHERE file_uuid = ?1`。
  - `ApiState` / `vfs/def.rs` に inode や uuid のキャッシュは見当たらない。
  - 補足: dedup を有効化すると uuid が複数 inode で共有されるため (項目 3)、索引は UNIQUE にしない。
- 対処: `CREATE INDEX IF NOT EXISTS idx_inodes_file_uuid ON inodes(file_uuid)` を初期化時に追加。

### 2. 階層情報の二重管理と save_inode の全削除・全挿入 ✅
- 指摘: `inodes.parent_id/name` と `dir_entries` が同じ事実を二重に持つ。
  `save_inode` はディレクトリ保存ごとに `dir_entries` を全削除→全挿入し、子ごとに存在確認 SELECT を行う。
  単一の parent_id/name ではハードリンク (`nlink` 列) を表現できない。
- 検証: ✅ 確認。むしろ初回指摘より状況は悪い。
  - `save_inode` (同 508-534 行): `DELETE FROM dir_entries WHERE parent_id = ?` → 子ごとに
    `SELECT 1 FROM inodes WHERE id = ?` → `INSERT`。1 トランザクション内だが子数に比例。
  - ディレクトリ保存の頻度: `vfs/file.rs`/`vfs/dir.rs` で親を save_inode する箇所が 4 か所、
    加えて `update_visibility_recursive` (`vfs/def.rs:323-360`) が祖先ディレクトリを 1 段ずつ
    `get_inode` → `save_inode` する。ファイル 1 個の作成・削除・移動で祖先全部の子リストが書き直される。
  - `get_inode` はディレクトリなら子を全件ロードする (同 383-392 行)。`util::get_full_path` は
    祖先を 1 段ずつ `get_inode` するので、パス解決 1 回で祖先全ディレクトリの子リストを読む。
  - ハードリンクは実装されている (`vfs/link.rs:157-`)。`child.nlink += 1` と
    `parent.children.insert(newname, ino)` により `dir_entries` には 2 行目が入るが、
    `inodes.parent_id/name` は元のまま。二つの正が実際に乖離する具体例。
    `get_full_path` は `inodes.parent_id/name` 側を使うので、リンク先のパスは常に元の場所を返す。
  - `dir_entries.file_type` は常に 0 で書かれ、読む側がない (死に列)。
- 対処案: `dir_entries` を唯一の正にし、子の追加・削除・改名を差分 SQL にする。
  `inodes.parent_id/name` は撤去するか、`nlink == 1` の場合のみのキャッシュと明記する。

### 3. file_uuid の一意性の前提が層ごとに食い違う (dedup) ✅ (現状は休眠)
- 指摘: dedup は既存 uuid を別 inode に共有させる。一方 `media_metadata` は
  `file_uuid` PK + `ino` UNIQUE、`photo_assets` は `UNIQUE(file_uuid)` で「uuid は inode 固有」を前提にしている。
  `remove_inode_data` は ref_count を見ずに uuid の実体を削除する。
- 検証: ✅ 確認。
  - `workers/dedup_worker.rs:118-125`: 重複検出時に `inode.file_uuid = Some(existing_uuid)` にして
    `increment_ref_count(existing_uuid)`、旧 uuid の実体を削除。uuid 共有モデルであることは確定。
  - `stores/media_metadata.rs:84-116`: `file_uuid TEXT PRIMARY KEY` + `UNIQUE INDEX (ino)`。
    upsert は `ON CONFLICT(file_uuid) DO UPDATE SET ino = excluded.ino` なので、共有 uuid の
    2 つ目の inode が 1 つ目の行を奪う。`photo_store.rs:378-423` の `UNIQUE(file_uuid)` も同様。
  - `storage/object_storage_backend.rs:279-288` `remove_inode_data`: `file_uuid` があれば
    無条件に `delete_physical_file(uuid)`。`get_ref_count`/`decrement_ref_count` の呼び出しは
    ラッパー (`object_storage_backend.rs`, `routing_metadata_store.rs`, multiplexed) と
    `vfs/def.rs:421-440` の `increment_ref`/`decrement_ref` だけで、後者は呼び出し元なし。
  - 休眠の確認: `start_dedup_worker` の呼び出し元はリポジトリ全体で 0 件。`content_hash` を
    書くのも dedup_worker のみ。したがって現行の稼働系では uuid は inode 固有で、実害は出ていない。
  - 付随: `set_cas_uuid` は `INSERT OR REPLACE` なので、既存行があると ref_count が 0 に戻る
    (`metadata_store_sqlite.rs:634-645`)。`increment_ref_count` は uuid 未登録時に
    `'pending_' || hex(randomblob(4))` という偽ハッシュ行を作る (同 665-680 行)。
    いずれも dedup を有効化した時に効いてくる。
- 対処案: dedup を復活させる前に「uuid は内容固有、inode 固有の識別子は ino」と決め、
  media_metadata / photo_assets のキーを ino (または `(ino, file_uuid)`) に変え、
  `remove_inode_data` を ref_count 経由の削除にする。復活させないなら `cas_blocks` と
  `vfs/def.rs` の increment_ref/decrement_ref を削除して前提を明文化する。

## 優先度: 中

### 4. photo_assets と media_metadata の列重複、virtual_path の非正規化 ✅
- 指摘: EXIF 系の列がほぼ同一。media_metadata は filename/virtual_path を持たない方針だが
  photo_assets は両方持つ。ディレクトリ rename 時に配下の `virtual_path` を更新する処理がない。
- 検証: ✅ 確認。
  - 列重複: `media_type, mime, extension, size, width, height, duration_ms, captured_at,
    modified_at, gps_lat/lon/alt, place_label, full_address, postal_code, camera_make/model,
    lens_model, iso, f_number, exposure_time, focal_length, orientation` の 24 列が両表に存在。
  - `media_metadata.rs:80-83` のコメントと `138-139` の `DROP COLUMN virtual_path/filename` で
    「パスは inode から解決」を明示。`photo_assets` は `virtual_path`/`filename` を保持し、
    `photo_store.rs:1793,1807,1901` で LIKE 検索・ソートに使う (非正規化の動機は正当)。
  - 陳腐化の経路: ディレクトリ改名・移動は `api/files.rs:2769,2850` / `vfs/file.rs:1000` /
    `webdav.rs:1972` とも対象 ino のみ `Renamed` を送る。`photo_event_worker.rs:236-242` は
    `inode.kind != File` で即 return するので、配下ファイルの再 upsert は起きない。
    `UPDATE photo_assets SET virtual_path` の一括更新はリポジトリに存在しない。
    `api/photos.rs` は `asset.virtual_path` をそのまま使い、読み出し時の再解決もない。
  - 結果: フォルダを改名すると Photo Explorer のディレクトリ絞り込みと表示パスが古いまま残る。
- 対処案: `Renamed` がディレクトリの場合に配下 asset を
  `UPDATE photo_assets SET virtual_path = new || substr(virtual_path, length(old)+1)
   WHERE virtual_path = old OR virtual_path LIKE old || '/%'` で一括更新する
  (媒体メタデータ側は影響なし)。列重複は photo 側を「写真固有列 + file_uuid 参照」に痩せさせるのが理想だが、
  同一 DB ファイルなので `JOIN` に切り替えるだけでよく、急ぎではない。

### 5. マイグレーションにバージョン管理がない ✅
- 検証: ✅ 確認。`user_version`/`schema_version` の SQLite 用途は 0 件
  (`api/ai.rs` の `schema_version` は JSON レスポンスの版)。
  `metadata_store_sqlite.rs:159-180`, `task_queue_store.rs:70-79`, `media_metadata.rs:138-139` は
  `let _ = conn.execute(ALTER ...)` で結果を捨てる。`photo_store.rs:3983-3996` の `ensure_column`
  だけが `PRAGMA table_info` で存在確認して `?` で失敗を伝播する。
- 対処案: 全ストアが同一ファイルを開くので、`PRAGMA user_version` を使う 1 本のマイグレーション
  ランナーに統合し、各ストアの `new()` は「期待バージョン以上か」を検査するだけにする。

### 6. 無限に増える表と時刻型の不揃い ✅
- 検証: ✅ 確認。`DELETE FROM audit_logs` / `DELETE FROM dedup_events` は 0 件。
  `log_audit` の呼び出しは 25 か所あり、監査ログは実際に増え続ける。
  `dedup_events.timestamp` は `Local::now().format("%Y-%m-%d %H:%M:%S")` の TEXT
  (`dedup_stats_sqlite.rs:74`)。他表は epoch 秒 INTEGER、`published_pages.created_at` は
  `strftime('%s','now')`。dedup 系は項目 3 のとおり休眠中なので当面は audit_logs だけが実害。
- 対処案: audit_logs に保持日数 (設定値) と起動時/日次の削除を入れる。

### 7. shares.inode_id NOT NULL の流用 ✅
- 検証: ✅ 確認。`api/shares.rs:293` でアルバム共有作成時に `inode_id: ROOT_INODE` を固定挿入。
  `list_shares_for_inode` は `photo_album_id IS NULL` で除外して整合を保っている
  (`metadata_store_sqlite.rs:1073`)。動作は正しいが、表定義からは意図が読めない。
- 対処案: `inode_id` を NULL 許容にし
  `CHECK ((inode_id IS NOT NULL) <> (photo_album_id IS NOT NULL))` を付ける。SQLite の列制約緩和は
  表の再作成が必要なので、項目 5 のランナー導入と同時に行うのが現実的。

### 8. ストアごとに 1 コネクション + Mutex ✅
- 検証: ✅ 確認。`stores/*.rs` の `Mutex<Connection>` は 5 ストア (config_store は都度 open)。
  r2d2/deadpool 等のプールは Cargo.toml に無い。ストア間は別コネクションなので互いにはブロック
  しないが、inode ストア内では読みが項目 2 の重い save_inode の後ろに並ぶ。
- 対処案: `SqliteMetadataStore` に読み取り専用コネクション (別 `Connection`) を追加し、
  `get_inode`/`get_inode_by_uuid`/`list_inodes` をそちらに振る。WAL なので読みは書きと並行できる。

### 9. 冗長化 (DB Redundancy Sync) の未完成 ⚠️ (指摘の一部を修正)
- 初回指摘: 起動時に db/wal/shm をファイルコピーし、以後 inode 系は全プールへ並列書き込み、
  photo/queue はプール 1 のみ。
- 検証: ⚠️ 「inode 系は全プールへ並列書き込み」は誤り。実態はさらに単純。
  - `MultiplexedMetadataStore::new` の呼び出し元は 0 件 (死にコード)。
  - `main.rs:455-471`: object backend ごとに `pools[0]` 配下の 1 つの `metadata.db` だけを
    `SqliteMetadataStore::new` で開く。
  - `main.rs:375-420` の "DB Redundancy Sync" は起動時に「存在しないプールへ db/wal/shm をコピー」
    するだけ。稼働中は他プールのコピーに一切書かれず、次回起動でも既に存在するため上書きされない。
  - よって他プールの `metadata.db` は「そのプールを初めて見た起動時点」で凍結した複製であり、
    復旧用途にはほぼ使えない。photo/queue/media/dedup の表も同じファイルに同居している
    (`runtime_metadata_db = db_paths.first()`) ので同様。
- 対処案: 冗長化を本当に要件にするなら、SQLite の `VACUUM INTO` や litestream 方式の定期
  スナップショットに置き換え、起動時コピーと `MultiplexedMetadataStore` は削除する。

## 良い点 (再検証)

### 10. 写真ドメインの制約設計 ⚠️ (表現を修正)
- 検証: DDL (`photo_store.rs:435-543`) は初回どおり。ただし初回の「クラスタと人物の 1 対 1」は
  不正確で、`PK(person_id, cluster_id)` + `UNIQUE(cluster_id)` が保証するのは
  「1 クラスタは最大 1 人物に属する (多対 1)」。1 人物が複数クラスタを持つのは許容されている
  (`photo_people.primary_cluster_id` があるのもそのため)。設計意図としてはこれが正しい。
  `COALESCE(manual_cluster_id, cluster_id)` の式インデックス、`photo_face_corrections` の履歴、
  `CHECK(parent_group_id != child_group_id)` は確認済み。

### 11. タスクキューの索引と claim 述語 ⚠️ (軽微な補足)
- 検証: `idx_task_queue_claim (status, queue, available_at, created_at)` に対し claim は
  `WHERE status='pending' AND queue=? AND available_at<=? ORDER BY created_at, id LIMIT 1`
  (`task_queue_store.rs:170-176`)。等値 2 列 + 範囲 1 列は索引で絞れるが、範囲列の後ろの
  `created_at` では順序保証が使えず、該当行に対する小さなソートが入る。実用上は問題ない規模。
  リース失効の回収 (`status='running' AND lease_expires_at < ?`) は索引先頭の status で絞れる。
  `prune_failed` (同 821-829 行) で failed の TTL 削除、`complete` で `task_results` も削除される。

### 12. ユーザー DB プレビューは immutable + 読み取り専用 ✅
- 検証: ✅ `api/db.rs:53-67`。`file:...?immutable=1&mode=ro` と
  `SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_URI`。識別子は `quote_identifier` で二重引用符エスケープ。

## 修正状況 (2026-09-06)

完了したものに ✅。設計判断が必要で今回触らないものは「保留」と理由を書く。
検証: `cargo test --lib` 175 件 pass、`cargo check --all-targets` 警告なし(既存分を除く)、
フロントは `tsc --noEmit` pass。

- [x] ✅ 1. `inodes(file_uuid)` の索引追加 — `metadata_store_sqlite.rs` の初期化に
      `idx_inodes_file_uuid` (非 UNIQUE。dedup の uuid 共有を許すため)。
      テスト `file_uuid_lookup_uses_an_index` で EXPLAIN QUERY PLAN が索引を使うことを確認。
- [x] ✅ 2. `save_inode` の `dir_entries` を差分更新に — 既存行を読み、消えた名前だけ DELETE、
      変わった/増えた名前だけ `INSERT ... SELECT ... WHERE EXISTS ... ON CONFLICT DO UPDATE`。
      子ごとの存在確認 SELECT は廃止(EXISTS ガードで同じ「dangling は警告してスキップ」を維持)。
      mtime だけの保存は書き込み 0 行になる。テスト `save_inode_diffs_dir_entries_and_skips_dangling_children`。
      **保留**: `inodes.parent_id/name` の撤去(Inode モデル改修が必要)。
- [x] ✅ 3. dedup 休眠中でも安全になる範囲の修正 —
      `set_cas_uuid` は INSERT OR REPLACE をやめ、既存 uuid 行を採用して ref_count を保持
      (テスト `set_cas_uuid_keeps_existing_ref_count`)。
      `ObjectStorageBackend::remove_inode_data` は ref_count > 1 なら実体を消さずデクリメント、
      最後の参照のときだけ物理削除 + `cas_blocks` 行削除。dedup 無効時は count 0 なので挙動不変。
      **保留**: uuid を inode 固有か内容固有かに決める設計判断と、media_metadata/photo_assets のキー変更。
- [x] ✅ 4. ディレクトリ改名・移動時に `photo_assets.virtual_path` を一括更新 —
      `PhotoStore::rename_directory_prefix(old, new)` を追加(substr 比較で LIKE エスケープ不要、
      `/trips/2026` と `/trips/2026-old` を区別。テスト `directory_rename_rewrites_only_descendant_paths`)。
      `photo_event_worker` は `Renamed` を受けると `DirectoryMoved` をデバウンスなしで即処理し、
      旧パス = 旧親の full path + old_name、新パス = 現在の inode の full path で更新。
      UI 通知は新 `PhotoEvent::AssetsMoved { old_path, new_path, count }` 1 件
      (資産ごとの個別イベントは broadcast の Lagged で他 worker を落とす恐れがあるため出さない)。
      フロント `PhotoExplorer.tsx` は `assets_moved` で一覧を再読込。
- [x] ✅ 5. `let _ = ALTER TABLE` の置換 — 共通ヘルパー `stores/schema.rs`
      (`column_exists` / `ensure_column` / `drop_column_if_exists`、テスト付き) を追加し、
      metadata_store_sqlite / task_queue_store / media_metadata / photo_store の全マイグレーションを
      存在確認つき・エラー伝播に統一。**保留**: `PRAGMA user_version` ランナーへの統合。
- [x] ✅ 6. `audit_logs` の保持期限つき削除 — 既定 365 日、`RAG_AUDIT_LOG_RETENTION_DAYS`
      (0 以下で無期限)。起動時と、`log_audit` 経由で 1 時間に 1 回掃く。
      テスト `audit_log_retention_prunes_old_rows`。
      **要判断**: 保持日数の既定値と、env ではなく settings_table の設定として登録するか。
      `dedup_events` は休眠中のため未対応。
- [ ] 7. `shares.inode_id` NULL 許容化 — 保留(表の再作成が必要。5 のランナー導入後に行う)。
- [x] ✅ 8. `SqliteMetadataStore` の読み取り専用コネクション分離 — ファイル DB のとき
      `read_conn` (`PRAGMA query_only = ON`) を追加し、`get_inode` / `get_inode_by_uuid` /
      `list_inodes` / `get_recursive_size` / CAS・param・audit・share・page の各 get/list を振り分け。
      複数文からなる `get_inode` と `list_inodes` は `unchecked_transaction` (DEFERRED) で
      スナップショットを揃える。`:memory:` は単一コネクションのまま(テスト互換)。
      テスト `read_connection_sees_committed_writes_on_disk_db`。
- [ ] 9. 冗長化の再設計 — 保留(方式の決定が先)。`MultiplexedMetadataStore` は死にコードのまま残置。

## 着手順の提案
1. 項目 1 (索引 1 行追加、無リスク)
2. 項目 4 のディレクトリ改名時 `UPDATE` (Photo Explorer の目に見える不具合)
3. 項目 5 のマイグレーションランナー (以降の表再作成の土台)
4. 項目 2 の dir_entries 差分更新 + 項目 8 の読み取りコネクション分離
5. 項目 3 は dedup を復活させるかどうかの判断が先
