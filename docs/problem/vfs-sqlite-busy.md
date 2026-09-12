# FUSE の書き込みが確率的に EIO を返す — SQLite の DEFERRED トランザクション昇格

調査日: 2026-09-10 / 検証環境: `rag-system-dev`(`/mnt/rag`, fuse `virtualfs`)
再検証: 2026-09-10（初版の根拠3点に誤りがあったため差し替え。詳細は末尾「初版からの訂正」）

## 症状

`/mnt/rag` 配下で `git clone` が必ず失敗する。`git init` は通る。

```
root@rag-system-dev:/mnt/rag# git clone https://github.com/OLIMEX/OLINUXINO
Cloning into 'OLINUXINO'...
warning: unable to unlink '/mnt/rag/OLINUXINO/.git/config.lock': Input/output error
error: could not lock config file /mnt/rag/OLINUXINO/.git/config: File exists
error: could not lock config file /mnt/rag/OLINUXINO/.git/config: File exists
fatal: could not set 'core.repositoryformatversion' to '1'
```

"File exists" は結果であって原因ではない。真因は 1 回の `unlink` が **EIO** を返し、ロックファイルが残ったこと。

## 再現

ローカルリポジトリの clone で 100% 再現する（ネットワーク不要）。

```
cd /mnt/rag/_ttest && git init repo && git clone /mnt/rag/_ttest/repo c1
```

strace（`-T` 付き）とバックエンドログの対応:

```
14480 unlink("/mnt/rag/_ttest/c4/.git/config.lock") = -1 EIO (Input/output error) <0.000407>
```
```json
{"action":"ERROR","ino":2944,"level":"ERROR",
 "message":"unlink: unlink_child failed: database is locked",
 "path":"/_ttest/c4/.git","service":"FS"}
```

git は `config.lock` を `O_CREAT|O_EXCL` で作り `config` へ rename する操作を clone 中に数十回繰り返す。そのうち 1 回の `unlink` が落ちると、以降の `O_EXCL` がすべて EEXIST になり fatal に至る。`git init` はこの操作が数回しかないので通ってしまう。

## 原因(1) — `unlink_child` の Err がすべて EIO になる

[`vfs/file.rs:727-728`](../../apps/backend-rs/src/vfs/file.rs#L727-L728) は `unlink_child` の Err を再試行なしで `libc::EIO` に変換する。一時的な競合と恒久的な障害を区別していない。

`libc::EIO` は vfs 配下に 36 箇所ある（file.rs 17 / xattr.rs 5 / dir.rs 4 / link.rs 4 / def.rs 3 / attr.rs 2 / lock.rs 1）。
うち 1 箇所（[`xattr.rs:40`](../../apps/backend-rs/src/vfs/xattr.rs#L40), ACL の JSON シリアライズ失敗）はストア由来ではないので、
**ストアの Err をそのまま EIO にしている箇所は 35**。`mkdir: link_child failed`, `rename: rename_entry failed`,
`symlink: save_inode failed`, `rmdir: unlink_child failed` などが同型で、今回 git で表面化しただけ。
**書き込み系のメタデータ操作はすべて同じ確率で EIO を返しうる**。

## 原因(2) — WAL での DEFERRED トランザクション昇格（本丸）

`Database` は WAL（[`stores/db.rs:116`](../../apps/backend-rs/src/stores/db.rs#L116), bootstrap 接続で一度だけ設定）と
`busy_timeout = 5000`（[`stores/db.rs:31`](../../apps/backend-rs/src/stores/db.rs#L31), `CONNECTION_PRAGMAS` として全接続に適用）を
設定済み。にもかかわらず EIO は **0.4ms で即返っている**。5 秒待っていない = busy handler がそもそも呼ばれていない。

[`stores/metadata_store_sqlite.rs:661`](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L661) の `unlink_child` は:

1. `conn.transaction()` → rusqlite の既定は **DEFERRED**
2. `entry_child()` の SELECT → ここで読み取りスナップショットが確定
3. `DELETE FROM dir_entries` → ここで書き込みへ**昇格**

WAL では、スナップショット確定後に別コネクションがコミットしていると、昇格時に SQLite は
`SQLITE_BUSY_SNAPSHOT` を**即座に**返す。デッドロック回避のため busy handler は意図的に呼ばれない仕様で、
`busy_timeout` はこの経路に一切効かない。

`TransactionBehavior::Immediate` はコードベースで **1 箇所も使われていない**（`TransactionBehavior` の出現数 0）。

### read-then-write と write-first を区別すること

`.transaction()` は 5 ファイルで計 35 箇所あるが、**全部が同じ障害クラスではない**。
先に SELECT を実行して読み取りスナップショットを確定させるもの（read-then-write）だけが `SQLITE_BUSY_SNAPSHOT` を踏む。
いきなり INSERT/UPDATE/DELETE から始まるもの（write-first）はスナップショットを取らないので**通常の `SQLITE_BUSY`** になり、
**`busy_timeout = 5000` が正常に効く**。修正対象は前者に限られる。

| ファイル | 計 | read-then-write（対象） | write-first（対象外） |
| --- | ---: | ---: | ---: |
| `stores/photo_store.rs` | 18 | 14 | 4 |
| `stores/metadata_store_sqlite.rs` | 9 | 6 | 3 |
| `stores/task_queue_store.rs` | 5 | 2 | 3 |
| `stores/dedup_stats_sqlite.rs` | 2 | 0 | 2 |
| **計** | **34** | **22** | **12** |

read-then-write 22 箇所の内訳:

- `photo_store.rs`: 539, 589, 631, 1159, 1333, 1815, 1857, 1873, 2049, 2095, 2169, 2219, 2287, 2356
- `metadata_store_sqlite.rs`: 601 `remove_inode`, 645 `link_child`, 663 `unlink_child`, 690 `rename_entry`,
  781 `refresh_visibility`, 882 `next_inode`
- `task_queue_store.rs`: 228 / 311（どちらも `complete_child_in_tx` 経由で SELECT → DELETE/INSERT/UPDATE）

`stores/config_store.rs` にも `.transaction()` が 1 箇所（[:115](../../apps/backend-rs/src/stores/config_store.rs#L115)）あるが、
これは**別の DB ファイル**なので競合しない（後述）。

### 競合相手は「同一プロセス内の別コネクション」

- [`main.rs:392-394`](../../apps/backend-rs/src/main.rs#L392-L394) のとおり photo/media/task/dedup は backend 0 と
  **同じ DB ファイル**（`db_paths.first()` = 通常 `runtime_metadata.db`, [`main.rs:529`](../../apps/backend-rs/src/main.rs#L529)）を共有する
- 被害者である `SqliteMetadataStore` 自身も含め、各ストアは
  [`Database::open_connection()`](../../apps/backend-rs/src/stores/db.rs#L148) で**自前の読み書きコネクション**を持つ
  （metadata は [`:101`](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L101)、media は [`:94`](../../apps/backend-rs/src/stores/media_metadata.rs#L94) ほか）
- 同一プロセス内でも**コネクションが別なら `SQLITE_BUSY_SNAPSHOT` は起きる**。これがこの問題の全体像

**書き込みを直列化するものは何もない。** [`db.rs:142`](../../apps/backend-rs/src/stores/db.rs#L142) の `Database::writer()`
（共有 write コネクション + Mutex）は本番コードから **1 箇所も呼ばれていない**（呼び出しは db.rs 内のテスト 2 箇所のみ）。
`metadata_store_sqlite.rs` 内の `self.writer()` は
[同ファイル:94](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L94) の**ストア自前の Mutex**であって、
`Database::writer()` とは無関係。[`db.rs:85-89`](../../apps/backend-rs/src/stores/db.rs#L85-L89) のコメント自身が
「各ストアが private コネクションで読み書きしているのは stage 1 の状態、読み取り分離は stage-2 の作業」と認めている。

`git clone` 中に実際にコミットして WAL を進めている相手として確認できたのは
[`workers/dedup_worker.rs:131`](../../apps/backend-rs/src/workers/dedup_worker.rs#L131) の `stats.record_dedup()`。
dedup ストアの独自コネクションから全書き込みで発火するため、常時の競合相手になる。
photo/media/thumbnail の各 event worker は拡張子でフィルタするので `.git` 配下のテキストには反応しない。

> **注意**: 初版にあった「`rag-index-worker` が別プロセスとして同じファイルに書く」は誤り。
> [`bin/rag_index_worker.rs`](../../apps/backend-rs/src/bin/rag_index_worker.rs) は 18 行のランチャで、
> [`workers/rag_index_worker.rs`](../../apps/backend-rs/src/workers/rag_index_worker.rs) には
> `rusqlite` / `Database` / `*Store` の参照が一つもなく（import しているのは型 `workers::task_queue::Task` のみ）、
> 実通信は HTTP。`TaskQueueStore::new` の呼び出しも [`main.rs:571`](../../apps/backend-rs/src/main.rs#L571) の
> バックエンドプロセス内だけ。**同じ DB ファイルに書く別プロセスは存在しない。**
> この事実が「修正方針(B)」を成立させる。

## 制約 — FUSE は単一スレッド

[`main.rs:725`](../../apps/backend-rs/src/main.rs#L725) の `fuser::mount2` は fuser 0.14 で
`Session::new(...).run()` に展開され、`run()` は `loop { ch.receive(buf) → req.dispatch(self) }` の
**単一スレッドループ**（リクエストを 1 件ずつ順に処理）。

したがって **FUSE コールバック内でブロックすると、その操作だけでなくマウント全体が停止する**。
`busy_timeout` の 5 秒をそのまま待たせる修正は「EIO が消える代わりに `/mnt/rag` が数秒フリーズする」に化ける。
**再試行の予算は `busy_timeout` とは独立に、数百 ms オーダーで持つこと。**

同じ理由で async 側も注意が要る。`api/` から `photo_store.` / `task_queue_store.` を同期呼び出ししている箇所が 72 に対し
`spawn_blocking` は 13 しかなく、ブロック時間が伸びると tokio ワーカースレッドを食い潰す。

## 影響範囲

- ロックファイル方式のツール全般（git のほか、エディタの `.swp`/一時ファイル、rsync の `.tmp` など）
- SMB/WebDAV 経由の書き込みも同じ経路を通る
- `unlink`/`rename` の失敗はユーザーに EIO として見えるが、**アプリによっては黙って握り潰され、
  ゴミファイルが残るだけになる**（今回 git が明示的に落ちてくれたのは幸運）

## 修正方針

再試行クロージャ化は安全であることを確認済み: 35 箇所すべての `transaction()`〜`commit()` 区間を走査したが、
`send(` / `fs::` / `await` / `Command::` / `storage.` などの**非 DB 副作用は 1 件もない**（純 SQL のみ）。
ストア間のネスト呼び出しもないので、ロック順序の逆転によるデッドロックリスクも低い。

### (A) 応急 — IMMEDIATE + 短い予算のバックオフ再試行

- ✅ `db.rs` に書き込み用トランザクションのヘルパ（例 `write_tx(|tx| ...)`）を追加し、`TransactionBehavior::Immediate` で開始する — `stores::db::begin_write(&mut conn)` を追加（`BEGIN IMMEDIATE`）。クロージャ形式にしなかったのは、IMMEDIATE なら BEGIN 時点で書き込みロックを取るため本文の再実行が不要で、既存の早期 return を書き換えずに済むから
- ✅ 同ヘルパに `SQLITE_BUSY` / `SQLITE_BUSY_SNAPSHOT` の指数バックオフ再試行を入れる。 — IMMEDIATE では BUSY_SNAPSHOT は構造的に出ず、BUSY は BEGIN 時に busy handler（SQLite 内蔵の指数バックオフ）で待つ。予算は共有 writer 接続の `busy_timeout` を **500ms** に下げて実現（`WRITER_BUSY_TIMEOUT`）。同一プロセス内の書き手は (B) の Mutex で直列化されるので、この待ちに入るのは他プロセスだけ
      **予算は `busy_timeout` の 5s ではなく 200〜500ms 程度**（FUSE 単一スレッドのため。上「制約」参照）
- ✅ `metadata_store_sqlite.rs` の read-then-write **6 箇所**をヘルパ経由に置き換える（601 / 645 / 663 / 690 / 781 / 882） — 全 10 箇所を `begin_write` に統一（write-first も含めた。単一 writer 上ではロック保持時間の差が無く、規約が 1 つの方が保ちやすい）
- ✅ `photo_store.rs` の read-then-write **14 箇所**をヘルパ経由に置き換える — 全 18 箇所
- ✅ `task_queue_store.rs` の read-then-write **2 箇所**をヘルパ経由に置き換える（228 / 311） — 全 5 箇所（dedup_stats の 2 箇所も）
- ✅ vfs 側は再試行を尽くしたときだけ EIO を返す（現状は 1 回の Err で即 EIO） — 待ちはストア側（busy handler 500ms）で行い、それでも Err のときだけ EIO になる。vfs 側のコードは変更なし

write-first の 12 箇所は `busy_timeout` が既に効いているので **(A) の対象外**。
機械的に全 35 箇所を置換すると、書き込みロックの保持時間だけ伸びて利益がない。

### (B) 本命 — 書き込みを `Database::writer()` に 1 本化

書き込み側は全部同一プロセス内（上記のとおり別プロセスの書き手はいない）なので、SQLite の busy 待ちに頼らず
**プロセス内で書き込みコネクションを 1 本にする**ほうが確実。書き込みコネクションが 1 本になれば
`SQLITE_BUSY_SNAPSHOT` は構造的に発生しない。仕組みは `Database::writer()` として既に存在し、
[`db.rs:85-89`](../../apps/backend-rs/src/stores/db.rs#L85-L89) が宣言した本来の姿でもある。

- ✅ 各ストアの書き込み経路を `open_connection()` の private コネクションから `Database::writer()` に移す — metadata / photo / media / task_queue / dedup_stats の 5 ストアとも `conn: Mutex<Connection>` を `db: Arc<Database>` に置き換え、`writer()` は `db.writer()` を返す。`open_connection()` の本番利用はゼロ（テスト用に残置）。**共有 Mutex なので writer guard を持ったまま他ストアを呼ばないこと**
- ✅ 読み取り経路は `open_reader()`（WAL の読み取りはライタをブロックしない）に寄せる — 既に各ストアが `reader()`（`open_reader()`）を持っていたので変更不要
- ✅ 移行後、(A) の再試行ラッパは他プロセス（将来の分離ノード等）に備えた保険として残す — `begin_write` + `WRITER_BUSY_TIMEOUT` として残る

|  | (A) IMMEDIATE + 再試行 | (B) `Database::writer()` に 1 本化 |
| --- | --- | --- |
| 変更量 | 22 箇所 + ヘルパ | 各ストアの writer 取得箇所（多い） |
| 確実性 | 確率を下げるだけ（再試行が尽きれば EIO） | 構造的に発生しない |
| FUSE 停止リスク | あり（予算管理が必要） | Mutex 待ちのみ、SQLite の busy 待ちは消える |
| 設計整合 | 応急処置 | db.rs が宣言した stage-2 |

まず (A) で出血を止め、(B) を本命として進める。

### (C) 別件 — `config_store.rs` の `busy_timeout` が 0

`ConfigStore` は [`main.rs:187`](../../apps/backend-rs/src/main.rs#L187) で `config_db_path`（`FS_SYSTEM_CONFIG_DB`）を
渡されており、競合対象の `runtime_metadata.db` とは**別ファイル**。本件とは無関係。

ただし [`config_store.rs:114`](../../apps/backend-rs/src/stores/config_store.rs#L114) は `Database` を経由せず
生の `Connection::open` を使うため、**`busy_timeout` が 0 のまま**。これは独立した実バグ。

- ✅ `config_store.rs` の全 `Connection::open` に `CONNECTION_PRAGMAS` 相当（少なくとも `busy_timeout`）を適用する — `open_config_connection()` で `busy_timeout = 5000`

### 回帰テスト

- ✅ `/mnt/rag` 上での `git clone`（ローカルリポジトリ版で 100% 再現するもの）を検証手順に追加 — 2026-09-12 に rag-system-dev で実施: 30 ファイルのローカルリポジトリを 3 回 clone して 3/3 成功。修正前バイナリでは単純な create→unlink ループでさえ 22 回目で EIO（`unlink_child failed: database is locked`）
- ✅ 書き込み負荷（dedup が回る大量ファイル作成）をかけながらの並行 `unlink` を検証手順に追加 — 1 MiB × 300 ファイルを書く並行プロセス下で create→unlink 300 回、EIO 0（dedup は未配線なので「dedup が回る負荷」は現状存在しない。下の訂正 #8）
- ✅ 修正後にマウント全体のフリーズが発生していないこと（`unlink` の p99 レイテンシ）を確認 — create→unlink 500 回: p50 0.66ms / p99 9.0ms / max 17ms。負荷下 300 回: p50 0.79ms / p99 8.1ms / max 24ms

進捗はこのファイルのチェックボックスを 1 件直すごとに ✅ へ更新すること（先回りして付けない）。

---

## 初版からの訂正

| # | 初版の記述 | 実際 |
| --- | --- | --- |
| 1 | `rag-index-worker` が別プロセスとして同じ DB ファイルに書く | **誤り。** SQLite に一切触れず HTTP 通信のみ。同じファイルに書く別プロセスは存在しない |
| 2 | read-then-write の DEFERRED が 35 箇所 | **誤り。** 35 は `.transaction()` の総数。read-then-write は 22、write-first が 12（+ 別 DB の config_store が 1）。write-first は `busy_timeout` が効くので障害クラスが違う |
| 3 | 競合表に `config_store.rs` を含めていた | **誤り。** 別 DB ファイルなので競合しない（`busy_timeout` 0 は別件のバグとして (C) に分離） |
| 4 | 「`Database::writer()` の Mutex は 1 コネクションしか直列化しない」 | 結論は正しいが、`Database::writer()` は本番から呼ばれておらず、実態は「何も直列化していない」 |
| 5 | WAL と `busy_timeout` の根拠に `db.rs:28-33` | 28-33 は `busy_timeout` のみ。WAL は `db.rs:116` |
| 6 | 「同型の変換は vfs 配下に 36 箇所」 | 36 は `libc::EIO` の総数。ストア Err → EIO は 35（`xattr.rs:40` は JSON シリアライズ失敗） |
| 7 | 「FsEvent → タスクキュー書き込みが集中」 | 未確認。photo/media/thumbnail worker は拡張子で弾くため `.git` 配下では動かない。確認できた常時競合相手は `dedup_worker.rs:131` の `record_dedup()` |

初版が触れていなかった制約として、**FUSE が単一スレッド**である点を「制約」節に追加した。

---

## 追記 (2026-09-10) — 競合相手の主役は audit ログ

FsEvent 網羅性の監査（[vfs-fsevent-coverage.md](vfs-fsevent-coverage.md)）の途中で、
上の「競合相手」節と訂正表 #7 が**まだ実態を捉えきれていない**ことが分かった。

`dedup_worker.rs:131` の `record_dedup()` は確かに常時の競合相手だが、量では主役ではない。
本当の主役は **audit ログの同期 INSERT** で、これは `.git` 配下のテキストでも当然発火する。

### 読み取り 1 回ごとに書き込みが 1 回走っている

[`vfs/fuse.rs`](../../apps/backend-rs/src/vfs/fuse.rs) は 15 個のコールバックで `self.log_action(...)` を呼ぶ:

```
lookup  setattr  mkdir  rmdir  create  open  write  read  access
unlink  rename   symlink  link  setxattr  removexattr
```

`lookup` / `open` / `read` / `access` が入っている点が重要で、**純粋な読み取り操作も含まれる**。
[`vfs/def.rs:94`](../../apps/backend-rs/src/vfs/def.rs#L94) の `log_action` は `log_audit` に流れ、
[`stores/metadata_store_sqlite.rs:1046-1065`](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L1046-L1065) が
`self.writer()`（= ストア自前の write コネクション）に

```sql
INSERT INTO audit_logs (timestamp, uid, gid, action, path, status, detail) VALUES (...)
```

を**同期で**1 件走らせる。加えて `AUDIT_PRUNE_INTERVAL_SECS` ごとに同じコネクションで retention sweep（`prune_audit_logs`）が走る。

つまり `git clone` 中に走る数万回の `lookup` / `open` / `read` が、そのまま数万回のコミットになって
WAL を前進させている。`SqliteMetadataStore` 自身の write コネクションからの書き込みなので、
**被害者である `unlink_child` の DEFERRED 昇格に対して、自分自身が最大の競合相手**という構図になる。

### 書き込みチャンクごとの inode UPDATE

[`vfs/file.rs:436`](../../apps/backend-rs/src/vfs/file.rs#L436) の `write` は
成功したチャンクごとに `update_content_metadata` → `save_inode` を呼ぶ。
FUSE の書き込みチャンクは既定 128KB なので、100MB のファイル 1 本で約 800 回の `UPDATE inodes`。
これも `read` の audit と同じコネクションから出る。

### 修正方針への影響

方針 (A)（IMMEDIATE + 再試行）と (B)（`Database::writer()` に 1 本化）はどちらも
**衝突を「捌く」対策**で、衝突の**量**には手を付けない。(B) を入れれば `SQLITE_BUSY_SNAPSHOT` は
構造的に消えるが、書き込みが 1 本の Mutex に直列化されるぶん
**read 1 回ごとの INSERT が FUSE 単一スレッドループの前で待つ**ようになる
（上の「制約」節と同じ理由で、マウント全体のレイテンシに直結する）。

したがって (A)/(B) と並行して、発生源を削る対策が必要:

- ✅ audit ログを非同期化する（チャネルに投げて別スレッドがバッチ INSERT する）。 — `VirtualFS` 内の `sync_channel(65536)` → `fuse-audit` スレッドが最大 512 件を 1 トランザクションで INSERT（`MetadataStore::log_audit_batch`）。満杯時はドロップして計数・警告
      FUSE コールバックから同期 DB 書き込みを外すことが本質
- ✅ 読み取り系（`lookup` / `open` / `read` / `access`）の監査を設定でオフにできるようにする。 — `FS_AUDIT_LEVEL` = off / write(既定) / all。`settings_table`・`docs/settings-reference.toml`・`Config`・`ConfigStore`・`AppConfig`・`/config` API に追加（Web UI のフォームは未追加）。read/write はチャンクごとではなくハンドルごとに 1 行
      `settings_table` に 1 行追加（監査レベル: off / write-only / all、既定は write-only）
- ✅ `write` の inode 更新を `release` / 一定間隔まで遅延させ、チャンクごとの `UPDATE` をやめる — ハンドルごとに 1 秒に 1 回 + flush/fsync/release/fallocate と同 inode の getattr/lookup/setattr で強制フラッシュ
- ✅ (B) 実施後に「read 主体のワークロード（`find /mnt/rag`、大きいファイルの連続読み）で — `find /mnt/rag -maxdepth 3 -type f` は修正前後とも 0.00〜0.01s（98 エントリ）。監査レベル既定 `write` では read 系の INSERT 自体が無くなった
      p99 レイテンシが悪化していないこと」を回帰テストに追加する

### 訂正表 #7 の更新

| # | これまでの記述 | 実際 |
| --- | --- | --- |
| 7' | 常時の競合相手は `dedup_worker.rs:131` の `record_dedup()` | 不足。`record_dedup()` は dedup 発火時のみ。**量の主役は `log_audit` で、read/lookup/open/access ごとに 1 INSERT**。次に `write` のチャンクごとの `save_inode` |
| 8 | `dedup_worker.rs:131` の `record_dedup()` が「確認できた常時の競合相手」 | **誤り。** `start_dedup_worker` は初回コミット以来どこからも呼ばれておらず（`VirtualFS` の `dedup_sender` は再帰サイズ計算スレッド行き）、`record_dedup()` は一度も発火していない。競合相手は `log_audit` と `write` ごとの `save_inode`、および photo/media/task の各ストアの private 接続 |

---

## 実施記録 (2026-09-12)

- (A)(B)(C) と追記の 3 項目をすべて実装。書き込み接続は `Database::writer()` の 1 本に統一し、全ストアの書き込みトランザクションは `stores::db::begin_write`（`BEGIN IMMEDIATE`）経由。writer 接続の `busy_timeout` は 500ms（`WRITER_BUSY_TIMEOUT`）。
- `stores/db.rs` に回帰テスト `immediate_write_transactions_are_not_snapshot_invalidated`（DEFERRED の read-then-write が別接続のコミットで `SQLITE_BUSY` になり、IMMEDIATE ではならないことを実証）と `writer_busy_timeout_is_bounded` を追加。
- FUSE 監査は非同期化 + `FS_AUDIT_LEVEL`（既定 write）。`write` の inode UPDATE はハンドルごと 1 秒スロットル。
- 同日追記: `audit_level` は Web UI（セキュリティ節）から変更でき、`AuditLevelHandle` 経由で再起動なしに反映される。dedup は配線せず削除した（[`vfs-fsevent-audit.md`](./vfs-fsevent-audit.md) B-3）。
