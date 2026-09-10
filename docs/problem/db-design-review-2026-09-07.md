# DB 設計の合理性確認 (2026-09-07)

対象: `apps/backend-rs/src/stores/migrations/0001_init.sql` (38 表 + `photo_asset_view`) と
各ストアの実クエリ。前回の判定は `docs/db-redesign-proposal-2026-09-06.md`
(段 1〜4 実装済み、段 5 判断待ち)。先行レビュー `db-design-review-2026-09-06.md` は全項目解決済みのため削除した。

検証方法:
1. 実運用 DB (`/data/rag-system/metadata/metadata.db`、inode 60 / photo 13) を複製し、
   参照整合性の不変条件を 12 本 SQL で照合。
2. 実データが小さいため 0001_init.sql から**合成 DB を生成** (inode 20 万 / photo_assets 20 万 /
   media_metadata 20 万 / faces 40 万 / similarity_items 10 万) し、コード中の実クエリを
   そのまま EXPLAIN QUERY PLAN + 実測。
3. 修正案は同じ合成 DB 上で索引を足して前後比較 (数値は 3 回の最小値)。

## 結論

**土台の設計は合理的。段 1〜4 の到達形は実物で確認できた。残る不合理は「索引と並行性」の層に集中している。**

前回「不合理」と判定した A〜E は解消済み。実測で確認した健全な点:

| 経路 | 実測 (20 万件) | 使われた索引 |
|------|----------------|--------------|
| `lookup(parent, name)` | 0.005 ms | `dir_entries` PK |
| `get_path(ino)` | 0.004 ms | `idx_inode_paths_ino` (covering) |
| `readdir` (子 1000 件) | 0.295 ms | `dir_entries` PK |
| 単票取得 (`WHERE ino=?` / `WHERE file_uuid=?`) | < 0.05 ms | PK / `idx_photo_assets_blob` |
| `get_children_metadata` の inode バルク読み (1000 件) | 4.1 ms | 3 文で N 非依存 |

実運用 DB の不変条件は **12 本すべて 0 件** (孤児 `photo_assets.ino` 0、`blobs` の孤児 0、
`inode_paths` 件数 = `dir_entries` + 1、dir_entry を持たない inode 0、`media_*` の孤児 0、
`photo_asset_faces` の孤児 0、`PRAGMA integrity_check` = ok)。
FK を張れない `photo_assets.ino` / `media_metadata` についても、実データでは乖離が起きていない。

以下 6 件が残課題。**①②③④は 20 万件規模で実測した実害**、⑤⑥は設計の一貫性。

---

## ① `photo_asset_view` にタイムライン用の索引が存在しない (最重要)

写真グリッドの主クエリ (`photo_store.rs:1340` `list_assets`) は
`ORDER BY COALESCE(captured_at, modified_at, 0) DESC, id DESC LIMIT ? OFFSET ?`。
並べ替えキーは段 3 で `media_metadata` (blob キー) に移ったので、駆動表 `photo_assets` には
順序付け可能な列が 1 本もない。結果、**毎ページが全表走査 + temp B-tree**:

```
SCAN a USING INDEX idx_photo_assets_blob
SEARCH i / b / m  (LEFT-JOIN, 各行)
CORRELATED SCALAR SUBQUERY 3  -- virtual_path: MIN(path) FROM inode_paths
CORRELATED SCALAR SUBQUERY 4  -- filename: dir_entries
USE TEMP B-TREE FOR ORDER BY
```

| クエリ | 現状 | `sort_time` 索引後 |
|--------|------|--------------------|
| タイムライン 1 ページ目 (LIMIT 100) | **151.9 ms** | **0.4 ms** |
| 100 ページ目 (OFFSET 9900) | 154.4 ms | 5.6 ms |
| 1000 ページ目 (OFFSET 99900) | 344.1 ms | 55.2 ms (keyset なら 0.4 ms) |
| ディレクトリ絞り込み + 並べ替え | 71.5 ms | — |
| `COUNT(*)` (view 経由) | 97.6 ms | — |

同じ索引が **類似写真の候補取得** (`refresh_similarity_for_asset`、`photo_store.rs:3905`) にも効く。
これは `photo_index_worker` が**インデックス 1 件ごとに 1 回**呼ぶ:

| | 現状 | 修正後 |
|---|---|---|
| 候補走査 1 回 (20 万件, `COALESCE(captured_at,modified_at) BETWEEN`) | **59 ms** (`SCAN a`) | **0.03 ms** (`SEARCH ... idx_photo_assets_sort`) |
| 20 万枚を初回インデックスしたときの累計 | **≈ 3.3 時間** | 数秒 |

到達形: `photo_assets` に**アクセス経路用の実体化列** `sort_time INTEGER`
(= `COALESCE(media_metadata.captured_at, modified_at)`、media 書き込みと同一トランザクションで更新) と
`CREATE INDEX idx_photo_assets_sort ON photo_assets(sort_time DESC, ino DESC)` を置き、
view は `a.sort_time` を公開して `ORDER BY sort_time DESC, id DESC` にする。
段 3 の正規化 (EXIF は blob 固有) 自体は正しい。足りないのは**並べ替えキーの実体化 1 列**だけで、
これは段 3 で消した「23 列の重複」とは別物 (1 列・単一の書き込み口)。
20 万行の backfill + 索引作成は 0.3 秒。
深いページは `OFFSET` を捨てて `(sort_time, id) < (?, ?)` の keyset 送りにすると 55.2 ms → 0.4 ms。

さらに `refresh_similarity_for_asset` の候補取得は `LIMIT 200` に `ORDER BY` が無いため、
「時間窓内の 200 件」が**走査順 (= blob 索引順) 依存の任意の 200 件**になっている。
索引を入れるなら `ORDER BY sort_time` を添えて時間的に近い順に確定させるべき。

## ② ディレクトリ一覧が子ディレクトリごとに再帰 CTE を回す

`api/files.rs:92` `inode_for_response` は**ディレクトリ 1 件ごとに** `get_recursive_size` を呼び、
`get_children` (`files.rs:1082`) と `get_children_stream` (`:1113`) は子全件をこれに通す。
`get_recursive_size` は `WITH RECURSIVE` で部分木を全走査する。

| | 実測 (20 万件ツリー) |
|---|---|
| `get_recursive_size` 1 回 (ルート = 全 20 万件) | 355 ms |
| `GET /files/1/children` (サブディレクトリ 201 個ぶん) | **3,478 ms** |

スキーマ側の欠落: 部分木サイズの集計を持つ場所がない。到達形は 2 案 —
(a) `inodes` に `subtree_size` を持ち `save_inode` / `link_child` / `unlink_child` の同一 tx で祖先に差分加算、
(b) 一覧ではディレクトリサイズを返さず、明示要求時のみ計算する。
①と違い索引では解決できない (集計そのものが O(部分木))。

## ③ `compute_visibility` が O(子数) で、ファイル作成ごとに走る

`refresh_visibility(parent)` は `compute_visibility` で親の**子集合を毎回作り直す**
(`metadata_store_sqlite.rs:393`)。呼び出しは `vfs/file.rs` の作成/削除/rename と
`api/upload.rs:656,847` — つまり 1 ファイル作成ごとに 1 回。

| 親ディレクトリの子数 | `compute_visibility` 1 回 | そのディレクトリに N 件取り込む累計 |
|---|---|---|
| 1,000 | 0.2 ms | 0.1 秒 |
| 10,000 | 2.2 ms | 11 秒 |
| 50,000 | 11.1 ms | 278 秒 |
| 100,000 | **23.1 ms** | **≈ 19 分** |

平坦なディレクトリへの一括取り込みで二次オーダーになる。到達形は差分更新:
新しい子の principal 集合 (`uid` + read ACL + その子の `inode_visibility`) だけを親の集合に
`INSERT OR IGNORE` し、集合が増えたときだけ祖先へ伝播する。撤回 (削除・ACL 剥奪) は
今の全再計算でよい (頻度が低い)。

## ④ FK 子側の索引が 5 本欠けている

SQLite は `ON DELETE CASCADE` / `SET NULL` の照合に子側索引が無いと全表走査する。

| 操作 | 現状 | 索引追加後 |
|------|------|-----------|
| `DELETE FROM photo_face_clusters WHERE id=?` (顔 40 万件) | **75.9 ms** | 0.3 ms |
| `DELETE FROM photo_assets WHERE ino=?` (similarity_items 10 万件) | 4.1 ms | 0.1 ms |
| `DELETE FROM photo_asset_faces WHERE id=?` (corrections 2 万件) | 1.0 ms | 0.03 ms |

クラスタの統合/削除は人物 UI の通常操作なので、顔が増えるほど 1 操作 76 ms が線形に伸びる。
不足しているのは以下 5 本 (`photo_asset_faces` の既存索引は
`COALESCE(manual_cluster_id, cluster_id)` の式索引で、FK 照合には使われない):

```sql
CREATE INDEX idx_photo_asset_faces_cluster        ON photo_asset_faces(cluster_id);
CREATE INDEX idx_photo_asset_faces_manual_cluster ON photo_asset_faces(manual_cluster_id);
CREATE INDEX idx_photo_similarity_items_asset     ON photo_similarity_items(asset_id);
CREATE INDEX idx_photo_face_corrections_face      ON photo_face_corrections(face_id);
CREATE INDEX idx_photo_albums_cover               ON photo_albums(cover_asset_id);
```

## ⑤ ストアごとに `Mutex<Connection>` 1 本で、WAL の並行読みを使っていない

- `SqliteMetadataStore`: `conn` (書き) + `read_conn` (読み) を各 1 本、両方 `Mutex`。
  つまり**全 HTTP / FUSE / SMB / worker のメタデータ読みが 1 本のコネクションに直列化**する。
- `PhotoStore` / `MediaMetadataStore` / `TaskQueueStore` / `SqliteDedupStatsStore`:
  `open_connection()` の**読み書き兼用 1 本**を `Mutex`。

結果、①②③の遅いクエリが互いをブロックする: 写真タイムライン 152 ms が
`photo_index_worker` の書き込みを止め、②の 3.5 秒がその間の全メタデータ読みを止める。
`Database` は `open_reader()` を用意しているので、到達形は
(a) 読みは要求ごとに取り出す**リーダープール** (WAL なので writer とも競合しない)、
(b) 書きは `Database::writer()` 1 本に集約 (段 1 の備考で先送りした判断)。
`Database` の作りは既に正しく、使い方だけが追いついていない。

## ⑥ 一貫性の穴 (小)

- **dedup が完全に死んでいる**: `start_dedup_worker` の呼び出し元は 0 件。実運用 DB では
  `blobs.hash` 全 NULL / `blobs.ref_count` 全 0 / `inodes.content_hash` 全 NULL /
  `dedup_events` `dedup_stats_global` 0 行。`blobs.ref_count` は「dedup 無効時は 0」なので
  名前どおりの参照数ではなく (実際の参照数は `inodes` の COUNT)、`inodes.content_hash` は
  `blobs.hash` と同じ事実の二重定義。段 5 の「表・trait ごと削除するか復活させるか」が未了。
- **`config` (system_config.db) だけ `Database` の外**: `config_store.rs:14` にインライン DDL、
  `user_version` なし、起動時に無条件 `DELETE FROM config WHERE key='ai_transformers_model_id'`
  (一度きりのデータ移行が恒久コードとして残っている)、`load()` は**呼び出しごとに
  `Connection::open`** (`ai_chat/status_payload.rs:266,402` のように 1 リクエストで 2 回開く)。
  「起動前に読むので別ファイル」の判断は妥当だが、DDL 版管理と接続の扱いは揃えられる。
- **`size` が 3 か所** (`inodes.size` / `blobs.size` / `media_metadata.size`)。view は
  `COALESCE(b.size, m.size, 0)`。正は `blobs.size` (実体のバイト数) のはずで、
  `media_metadata.size` は残す理由が無い。
- **全文検索が 8 列 LIKE**: `list_assets` の `q` は
  `filename/virtual_path/place_label/full_address/postal_code/camera_*/lens_model` に `LIKE %…%` で
  20 万件 **367.9 ms**。FTS5 の外部コンテンツ表を 1 枚足す余地がある (段 5 の sqlite-vec と同じ枠)。
- **`load_inodes` の派生サブクエリが一覧経路では捨てられている**: `parent_ino` / `name` の
  相関サブクエリ 2 本を引いた直後に `get_children_metadata` が両方を上書きしている
  (`metadata_store_sqlite.rs:1155-1157`)。1000 件で 4.1 ms → 2.3 ms 相当の無駄。
  `nlink` の COUNT だけ残せばよい。
- **`task_queue` の claim が temp B-tree**: `WHERE status=? AND queue=? AND available_at<=?`
  の範囲条件が `ORDER BY created_at` より前にあるため索引で順序が取れない。
  キュー深さが浅いので実害は小さい (実測対象外)。

---

## 実施進捗

段ごとに完了した項目に ✅ を付ける。**先書き禁止**。

- [ ] ① `photo_assets.sort_time` + `idx_photo_assets_sort`、view に公開、`list_assets` と
      `refresh_similarity_for_asset` を索引の効く述語に変更 (類似候補に `ORDER BY sort_time` も追加)
- [ ] ① 深いページの `OFFSET` → keyset (`(sort_time, id) < (?, ?)`)
- [ ] ② 一覧からディレクトリの再帰サイズを外す / または `subtree_size` の差分維持
- [ ] ③ `refresh_visibility` を差分更新に (撤回時のみ全再計算)
- [ ] ④ FK 子側索引 5 本
- [ ] ⑤ 読みをリーダープールに、書きを `Database::writer()` に集約
- [ ] ⑥ dedup 表・trait の削除可否 (段 5)、`config` の `Database` 化、`media_metadata.size` 撤去、
      `load_inodes` の不要サブクエリ削除、FTS5 の判断
