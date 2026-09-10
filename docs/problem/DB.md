結論: 土台は合理的。残る不合理は「索引と並行性」に集中
段1〜4の到達形は実物で確認できました。実運用DBの参照整合性は不変条件12本すべて0件（孤児 photo_assets.ino 0件、孤児 blob 0件、inode_paths 件数 = dir_entries+1、integrity_check = ok）。FK を張れない photo_assets／media_metadata でも乖離は起きていません。FS経路も健全で、lookup 0.005ms・get_path 0.004ms（covering index）・readdir(1000件) 0.295ms。

残課題6件のうち、①〜④は20万件で計測した実害です。

① タイムラインに索引が存在しない（最重要） — 並べ替えキー COALESCE(captured_at, modified_at) が段3で media_metadata（blobキー）に移った結果、駆動表 photo_assets に順序付け可能な列が1本もなく、毎ページが全表走査+temp B-tree。

現状	sort_time索引後
タイムライン1ページ目	151.9 ms	0.4 ms
類似候補走査（1資産あたり）	59 ms	0.03 ms
20万枚の初回インデックス累計	≈3.3時間	数秒
正規化自体は正しく、足りないのは並べ替えキーの実体化1列だけです（20万行のbackfill+索引作成で0.3秒）。段3で消した「23列の重複」とは別物です。

② ディレクトリ一覧が子ディレクトリごとに再帰CTEを回す — files.rs:92 の get_recursive_size を子全件に通すため、GET /files/1/children が20万件ツリーで 3,478 ms。索引では解決できません（集計自体がO(部分木)）。

③ compute_visibility が毎ファイル作成でO(子数) — 平坦ディレクトリへの一括取り込みが二次オーダー。子10万件で1回23.1ms、10万件取り込み累計**≈19分**。差分更新にすべきです。

④ FK子側索引が5本欠落 — photo_face_clusters 1件削除が顔40万件で75.9ms → 0.3ms。既存の式索引 COALESCE(manual_cluster_id, cluster_id) はFK照合に使われません。

⑤ 各ストアが Mutex<Connection> 1本 — WALの並行読みを使っておらず、①②の遅いクエリが互いをブロックします。Database::open_reader() は用意済みで、使い方だけ追いついていません。

⑥ 一貫性の穴（小） — dedupが完全に死んでいる（start_dedup_worker 呼び出し0件、blobs.hash/ref_count/inodes.content_hash は実DBで全NULL/0）、config だけ Database の外（インラインDDL・版管理なし・呼び出しごとに Connection::open）、size が3か所、全文検索が8列LIKEで368ms。

文書末尾に未着手の進捗表を付けてあります（先書き禁止の規約に従い全て未チェック）。修正に着手しますか。①と④だけでも写真系の主要経路が実測380倍・250倍改善します。

---

# コード照合による検証 (2026-09-08)

上記6件をコードと実DDLに照合した結果。稼働DBがこの作業ツリーに無いため、
確認したのは**構造とクエリプラン**まで。ms値と「実運用DBで全NULL/0」は別環境の計測に依存する。

## 妥当と確認できた点

| | 検証方法と結果 |
|---|---|
| ① | `0001_init.sql` を実体化して `EXPLAIN QUERY PLAN` を取得 → `SCAN a USING INDEX idx_photo_assets_blob` + `USE TEMP B-TREE FOR ORDER BY` + 相関サブクエリ2本 (`virtual_path` / `filename`) を再現。類似候補走査も `SCAN a`。LEFT JOIN 越しの `COALESCE` が並べ替えキーである以上、索引で救えないという診断は正しい |
| ② | `files.rs:92` → `files.rs:1082` (`get_children`) / `:1113` (`get_children_stream`)、`metadata_store_sqlite.rs:1164` の `WITH RECURSIVE`。子N個 × 部分木S = 木全体なので、一覧1回が O(木全体) になるのは構造どおり |
| ③ | `compute_visibility` (`metadata_store_sqlite.rs:393`) は `dir_entries WHERE parent_ino=?` 全件。呼び出し側が**親inoを直接渡す**ため `force=true` が親に当たり、毎回必ず O(子数) が走る。二次オーダーは確定 |
| ④ | 実DDLから FK 子側索引を機械的に列挙 → 欠落は**6本** (下記の訂正1) |
| ⑤ | photo / media / task / dedup は `open_connection()` の読み書き兼用1本。metadata のみ `read_conn` あり |
| ⑥ | `start_dedup_worker` 呼び出し0件・`content_hash = Some` は `dedup_worker.rs` 内のみ / config は別ファイル (`system_config.db`) でインラインDDL・呼び出しごと `Connection::open`・`user_version` なし / `size` 3箇所 / 8列LIKE / `load_inodes:211-214` の派生2本を `get_children_metadata:1155-1157` が上書き — すべて記述どおり |

## 訂正

### 訂正1: ④ は5本でなく **6本**。`photo_people.primary_cluster_id` が漏れている

```sql
CREATE INDEX idx_photo_people_primary_cluster ON photo_people(primary_cluster_id);
```

`FOREIGN KEY(primary_cluster_id) REFERENCES photo_face_clusters(id) ON DELETE SET NULL` で、
④のベンチが測っている「クラスタ削除」でまさに全表走査される側。`photo_people` は小さいので
実害は小さいが、DDLリストには入れるべき。

### 訂正2: ① は現在の接続構成では「同一トランザクション」で実装できない (要順序変更)

到達形は「media 書き込みと同一トランザクションで更新」としているが、
`MediaMetadataStore` (`media_metadata.rs:81`) と `PhotoStore` (`photo_store.rs:375`) は
それぞれ `open_connection()` で**別コネクション**を持つ。跨るトランザクションは張れない。

つまり **① は ⑤(b) に依存する**が、進捗表では独立項目として並んでいる。
順序を入れ替えるか、別トランザクション書き込みを許容してクラッシュ窓の突合手段を決める必要がある。

併せて `idx_photo_assets_blob` は仕様上**非UNIQUE** (複数inoが1blobを指しうる) なので、
media 側1行の更新は該当 `blob_id` を持つ **`photo_assets` 全行**の `sort_time` を更新する必要がある。

### 訂正3: ⑤ は過小評価。レイテンシではなく**失敗モード**

`Database::writer()` には**本番呼び出し元が0件** (`db.rs` 内の自テストのみ)。
5ストア全部が `open_connection()` で独自の書き込みコネクションを持つ。
ストアごとの `Mutex` はストア間を直列化しないので、競合は SQLite のファイルロックで起き、
`busy_timeout = 5000` を超えると **`SQLITE_BUSY` で失敗**する。
②の3.5秒が writer を握っている間に別ストアの書き込みが落ちうる、という話であって
「互いをブロックする」だけではない。

なお DB.md 要約の「各ストアが `Mutex<Connection>` 1本」は metadata store については不正確
(レビュー本文 `db-design-review-2026-09-07.md` は正しく書き分けている)。

### 訂正4: 進捗表の所在

「文書末尾に未着手の進捗表を付けてあります」とあるが、DB.md には表が無い。
実体は `docs/db-design-review-2026-09-07.md` の末尾「実施進捗」。

## レビューの見落とし (小)

- **③の呼び出し元が不足**: 本文は `vfs/file.rs` と `api/upload.rs:656,847` を挙げるが、
  `vfs/link.rs:112,220` と `ai_chat/operations.rs:131,132,173` にもある。
  結論は変わらないが、差分更新化では全経路を通す必要がある。
- **③の撤回パス**: 「撤回 (削除・ACL剥奪) は全再計算でよい (頻度が低い)」としているが、
  実際はそこまで低頻度でない。`(ino, principal)` の参照カウントにすれば両方向とも差分化でき、
  コード量もほぼ変わらない。
- **一覧GETの中に書き込みがある**: `inode_for_response` は `ensure_directory_url_uuid` 経由で
  uuid 未設定ディレクトリに `save_inode` する (`files.rs:69-73`)。ディレクトリごと1回きりだが、
  大きい木の初回一覧でN回の書き込みが読み取りリクエスト中に走り、②と⑤を複合させる。
- **`size` 3箇所は media 側撤去だけでは閉じない**: view は `blobs.size` を、
  `get_recursive_size` は `inodes.size` を読む — **別経路が別ソースを見ている**
  (写真グリッドとディレクトリサイズが食い違いうる)。`media_metadata.size` を消しても
  `inodes.size` と `blobs.size` の正を決める作業が残る。

## 着手順の推奨

**④ → ⑤(b) → ① → ③ → ②**

- ④ はDDL 6行のみ。コード変更も整合性リスクもゼロで単独投入できる。
- ⑤(b) を①より先に置くのは訂正2の理由。
- ② は (b)案 (一覧ではディレクトリサイズを返さない) が圧倒的に安い。
  `subtree_size` の祖先差分維持は③と同種の整合性負債を増やすので、
  フロントが一覧でディレクトリサイズを本当に必要としているかを先に確認する価値がある。

---

# 前提条件を反映した再評価 (2026-09-08)

## 前提

1. **外部公開・正式運用はしていない。過去データの互換は考慮不要**（DBファイルは作り直してよい）
2. **UX は現在と同等もしくはそれ以上**であればよい

この2条件で、前節の「機能変更／罠」判定のうち4件が解消する。

## 前提1で消えた懸念

| 元の懸念 | 新しい判断 |
|---|---|
| ⑥ config の `Database` 化で既存インストールが `LegacySchema` で起動不能 | **消滅**。DBファイルを作り直せばよい → 実施可 |
| ① keyset が API 契約 (`offset`/`next_offset`) を壊す | **消滅**。Web (`AlbumsView.tsx:325-327`) とモバイルを同時に直せばよい。UX は「深いページが速くなる」で向上 → 実施可 |
| ⑥ dedup 表・trait の削除は機能削除 | **消滅**。現状ゼロしか返さないので UX 不変 → 実施可 |
| ⑥ `media_metadata.size` 撤去でサイズ0表示 | 単一バックエンド構成なら **消滅** → 構成の確認のみ |

## 前提では消えない問題 (3件)

「過去データ」ではなく「これからの動き」の話なので、前提1では解決しない。

### 1. ② ディレクトリサイズ — (b)案は前提2に反する

再帰サイズは `FileGrid.tsx:130` / `FileList.tsx:202` で実際に表示されている。
「一覧では返さない」は画面から数字が消えるため **前提2に抵触する**。残る2案:

- **(a) `inodes.subtree_size` を差分維持** — 正確・高速だが、維持すべき不変条件が1つ増える。
  ③と同種の「差分維持」負債で、本件でもっとも壊れやすいカテゴリ。
- **(c) 一覧は即返し、サイズだけ後追いで埋める** — 既存の `get_children_stream` (SSE) を使い、
  一覧を先に描画してサイズを後から流す。**UX はむしろ向上**（3.5秒待たずに一覧が出る）し、
  新しい不変条件を増やさない。

→ **(c) を採用する。**

### 2. ⑥ FTS5 は日本語で使えない（実測で確認）

`tokenize='trigram'` を実測:

```
"東京都渋谷区で撮影した写真" に対して
  MATCH '渋谷区' (3文字) → 1件 ✅
  MATCH '東京'   (2文字) → 0件 ❌
```

trigram は3文字未満を扱えない。日本語の2文字検索（「東京」「桜」「花火」）は日常的なので
**明確な UX 低下**。unicode61 は和文を分かち書きしないのでさらに不可。

→ **FTS5 は計画から外す。** 遅さの主因は view の相関サブクエリ2本
(`filename` / `virtual_path`) を1行ごとに引く構造なので、そちらを外せば足りる。

補足: **① の索引が入ると検索も自動的に速くなる**。索引順に走査して LIMIT に達したら
止められるため、現在のように全件を並べ直す必要が無くなる。FTS5 の要否は
① 実施後に再測定して判断する。

### 3. ① `sort_time` の定義が現行と不一致（前提と無関係の誤り）

```
現行の実効キー:   captured_at → modified_at → inodes.mtime_ns/1e9 → 0
レビューの定義:   captured_at → modified_at
```

抜けている段は **EXIF の無い写真の並び順**。レビューどおり作るとその写真が末尾に沈む =
前提2に抵触する。

正しい定義にすると `sort_time` が `inodes.mtime_ns` に依存するため、
**更新箇所は「media 書き込み時」だけでは足りない**（ファイル書き換え／touch 時にも必要）。
着手前に更新点を確定させること。

## 残る実装上の罠 (3件、前提の影響を受けない)

- **⑤ 書き込み接続の1本化**: 集約前に「トランザクション中に別ストアを呼ぶ箇所」の有無を確認。
  あると `cannot start a transaction within a transaction` になる。
- **⑥ `load_inodes`**: 4つの呼び出し元のうち `get_children_metadata` だけが派生列を捨てている。
  削除ではなく一覧専用バリアントの追加にする。
- **③ 可視性の差分更新**: 全再計算がもたらす自己修復性を失う。
  ただし本番データが無く `rebuild_visibility` でいつでも作り直せるため、**前提1でリスクは大幅に低下**。

## 改訂後の着手順

```
1. ④ FK索引6本                    … DDLのみ。即入れてよい
2. ⑤ 書き込みを Database::writer() に集約 + 読みプール   … ①の前提
3. ① sort_time + idx_photo_assets_sort  … 定義を先に確定（mtimeフォールバック込み）
4. ① keyset + フロント/モバイル対応
5. ② (c)案 サイズ後追い（SSE）
6. ③ 可視性の差分更新              … 最も慎重に
7. ⑥ 掃除（config の Database 化, dedup 削除, media_metadata.size, load_inodes）
   ※ FTS5 は対象外。① の後に検索速度を再測定して判断
```

## 結論の変化

前節「無条件に安全なのは ④ だけ」
→ **① の定義を詰め、② を (c)案にし、FTS5 を落とせば、全項目を UX 同等以上で実施できる。**
