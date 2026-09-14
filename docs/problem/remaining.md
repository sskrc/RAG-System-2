# 残課題 (2026-09-14 統合版)

`remaining.md` (個別監査 = VFS / AI・RAG / コード構造 / セキュリティ / フロントエンドの残り) と
`whole-repo-audit-2026-09-12.md` (白紙の目でリポジトリ全体を読み直した全体監査) を 2026-09-14 に
1 本へ統合した。統合にあたって**全項目をコードと突き合わせ直し**、数値・行番号・事実関係を更新した
(食い違っていた箇所は末尾の [統合時に直した記述](#統合時に直した記述) に一覧)。

**運用**: 1 件直したらその節を**この文書から削除する**。要約はコミットメッセージに残す。
部分完了は見出しを `[~]` にして残作業だけに本文を縮める。`⏸` は理由付きの保留。
検証環境は `rag-system-dev` (`/mnt/rag`、DB は 2026-09-12 に新スキーマで再作成済み)。

## 番号の規約 (重要)

**番号は絶対に振り直さない。** コード中の約 40 箇所のコメントが `remaining.md <n>` を参照しており
(`grep -rn 'remaining\.md' --include=*.rs --include=*.tsx`)、その多くは**既に解決して本文から消えた
項目**を指している。番号を再利用すると、それらのコメントが別の話を指すようになる。

統合で 2 つの番号体系がぶつかったため (両文書とも 4 / 5 / 8 / 12 / 17 を別の内容に使っていた)、
次のとおり名前空間を分けた。

| 接頭辞 | 由来 | 例 |
| --- | --- | --- |
| 数字のみ | 旧 `remaining.md` (= 既存のコードコメントが指す番号) | `4`, `12`, `28` |
| `W-` 付き | 旧 `whole-repo-audit-2026-09-12.md` (2026-09-12 の全体監査) | `W-1`, `W-15` |

旧全体監査の解決済み項目 = **W-9** トレースログ・**W-10** 設定レジストリの乖離 (`9071f21`)・
**W-11** FK 索引・**W-13** CI がない (`40c07d1`)・**W-14** `rebuild_worker` が死んでいる (`77ace8b`)。
コード中で `whole-repo-audit-2026-09-12.md 9` を参照していた [`ai_chat/trace.rs`](../../apps/backend-rs/src/ai_chat/trace.rs) は
この統合に合わせて `remaining.md W-9` に直した。

## 索引

| 節 | 項目 |
| --- | --- |
| [VFS / ストレージ](#vfs--ストレージ) | [W-1](#w-1-fuse-の-read-がチャンクごとに-sqlite-を-3-回引く-★) ★ ・ [W-6](#w-6-get-ハンドラがグローバル書き込みミューテックスを取る) ・ [4](#-4-共有-writer-の待ちを踏まえた書き込みハンドラの整理) ・ [W-4](#w-4-google-drive-バックエンドがブロッキング-http-を-async-ハンドラから叩く) |
| [API / データアクセス](#api--データアクセス) | [W-3](#w-3-写真系-8-箇所が全件ロード--rust-側-n1--rust-側集計-★) ★ ・ [W-5](#w-5-get-photosassets-だけlimitoffset-の後に-rust-で可視性フィルタしている) ・ [W-2](#w-2-ディレクトリ一覧がサブディレクトリごとに全部分木を再帰集計する) ・ [W-12](#w-12-ディスク使用量-api-が木全体を-json-にして返す) ・ [W-16](#w-16-サービス死活監視が毎リクエスト実プローブする) ・ [W-17](#w-17-get_children-にページングがなくストリーム版と二重実装) ・ [W-7](#w-7-mime-判定が-2-実装あり経路で-content-type-が変わる) |
| [セキュリティ](#セキュリティ) | [12](#-12-内部トークン-ai-ノード用と-backend-ワーカー用でトークンが同じ-★-b-1) ★ ・ [W-15](#w-15-認証なし公開経路が所有者になりすまして内部ハンドラを呼ぶ) ・ [17](#-17-フロントの推移依存に残る既知脆弱性-b-11--8-3) |
| [AI / RAG](#ai--rag) | [W-8](#w-8-ai-チャットのプロンプトが日本語固定でi18n-を無視している) ・ [W-20](#w-20-ai-worker-が画像を-base64-json-で受け渡している) ・ [5](#-5-内容が変わっていない再インデックスで-gpu-段をやり直す) ・ [8](#-8-既定値・しきい値の調整余地-モデル--score_threshold) |
| [バックエンド構造](#バックエンド構造) | [26](#-26-環境変数の直接読み取りが-172-箇所-3-7) ・ [W-19](#w-19-リポジトリ・スクリプトの衛生) ・ [W-21](#w-21-細かいもの) |
| [フロントエンド構造](#フロントエンド構造) | [28](#-28-巨大コンポーネントの残り-3-11) ・ [W-18](#w-18-swr-が-1-ファイルでしか使われていない) ・ [10](#--⏸-10-140-桁超の行が-1439-行-インラインスタイル由来) |
| [フロントエンド設計](#フロントエンド設計) | [33](#--⏸-33-ビューア-89-ファイルのダーク固定-段階移行の途中) ・ [34](#--⏸-34-パレット-dark-の---accent-solid-が白文字で-4191) ・ [35](#--⏸-35-実機で見ていないフロントの修正) |
| [リポジトリ](#リポジトリ) | [11](#--⏸-11-git-が-410mb-のまま-履歴の書き換えが未実施) |

★ = 影響が大きいもの。

## 対象と規模 (2026-09-14 実測)

| | |
| --- | --- |
| `apps/backend-rs` | Rust 141 ファイル / 81,348 行 |
| `apps/frontend-web` | TS/TSX 94,567 行 |
| `apps/ai-worker` | Python 3,720 行 (うちテスト 992 行) |
| `async-setup.sh` | 3,806 行 / 設定 250 項目 |
| テスト | Rust 256 関数 / フロント 24 ファイル (`src/**` 23 + `preview-runtime/**` 1) / CI あり ([ci.yml](../../.github/workflows/ci.yml)) |

---

## VFS / ストレージ

## W-1. FUSE の `read()` が、チャンクごとに SQLite を 3 回引く ★

**場所** [vfs/file.rs:377](../../apps/backend-rs/src/vfs/file.rs#L377) /
[stores/metadata_store_sqlite.rs:204-305](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L204-L305)

`VirtualFS::read()` は本体に入る前に必ずこれを実行する。

```rust
// Check inline pattern first (Global optimization)
if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
    if let Some(pattern) = inode.inline_pattern { ... }
}
```

`get_inode()` は 1 回で **3 本の SQL** を投げる (`inodes` + 相関サブクエリ 3 本、`acls`、`xattrs`)。
さらに `HashMap` と `String` を十数個確保して `Inode` を組み立て、`Arc` に包む。

FUSE の read は既定 128KB 単位なので、**1GB のシーケンシャル読み出し = 約 8,192 回 × 3 = 24,000 本の SQL**。
(併記していた「読み取り接続が `Mutex` 1 本で直列化される」は 2026-09-13 に解消済み —
[db.rs:328](../../apps/backend-rs/src/stores/db.rs#L328) の `Database::reader()` が接続プールになった。
クエリ本数そのものは変わっていない。)

`inline_pattern` が付くのは [file.rs:251](../../apps/backend-rs/src/vfs/file.rs#L251) の
「作ったばかりで一度も書かれていない空ファイル」だけ。つまり **実データを持つファイルの読み出しは、
100% 空振りする判定のために全チャンクで DB を引いている**。

- 方向: `open()` の時点で `inline_pattern` を解決し、`OpenFile` (既に `ino` / `audited` /
  `pending_size` / `writable` を持つ) に載せる。read 側は `open_files` の参照だけで済む。
- 併せて: FUSE の属性 TTL が [util.rs:5](../../apps/backend-rs/src/util.rs#L5) で **1 秒**固定。
  カーネルキャッシュがほぼ効かないので `getattr` / `lookup` も同じ 3 クエリを繰り返す。
  外部書き込みがない構成では 5〜30 秒に上げるだけでメタデータ問い合わせが桁で減る。
- inode キャッシュ (LRU) は**どこにも存在しない** (`grep -rn 'lru\|moka\|inode_cache'` が 0 件。2026-09-14 再確認)。

## W-6. GET ハンドラがグローバル書き込みミューテックスを取る

**場所** [api/files.rs:57-80](../../apps/backend-rs/src/api/files.rs#L57-L80)

```rust
fn ensure_directory_url_uuid(state, inode_arc) -> Arc<Inode> {
    ...
    inode.file_uuid = Some(uuid::Uuid::new_v4().to_string());
    match state.metadata.save_inode(updated.clone()) { ... }   // ← 書き込み
}
```

`inode_for_response()` の冒頭にあるので、**`GET /metadata/:ino/children` などの読み取り API が
`Database::writer()` を取り、`BEGIN IMMEDIATE` トランザクションを開く**。
`writer()` は FUSE のメタデータ書き込みと同じ 1 本のミューテックス
([stores/db.rs:140](../../apps/backend-rs/src/stores/db.rs#L140))。

**2026-09-14 の再確認で範囲を訂正**: 初版は「ディレクトリに URL UUID を振る経路はここ以外に存在しない」と
書いていたが、これは誤り。`file_uuid` を振らないのは **FUSE の `mkdir` だけ**である。

| ディレクトリ作成経路 | `file_uuid` |
| --- | --- |
| FUSE `mkdir` ([vfs/dir.rs:118](../../apps/backend-rs/src/vfs/dir.rs#L118) → `new_inode(.., None, ..)`) | **振らない** |
| API `POST` ([api/files.rs:2026](../../apps/backend-rs/src/api/files.rs#L2026)) / WebDAV `MKCOL` ([webdav.rs:1496](../../apps/backend-rs/src/api/webdav.rs#L1496)) | 振る (`RoutingMetadataStore::create_directory` → [`ObjectStorageBackend::create_directory`](../../apps/backend-rs/src/storage/object_storage_backend.rs#L523)) |
| `local_fs` バックエンド | 振る (ino から決定的に導出、[local_fs_backend.rs:200](../../apps/backend-rs/src/storage/local_fs_backend.rs#L200)) |

したがってこの遅延書き込みが効くのは **マウント越しに作られたディレクトリと、スキャンで取り込んだ
既存データ**である。本プロジェクトはマウント経由の作成が主経路なので、実害は残る:

- **Web UI から初めて開いた一覧表示で、対象サブディレクトリの数だけ書き込みトランザクションが連続する**
- その間、マウント全体のメタデータ書き込みが writer ミューテックス待ちになる
- 「読み取り API が書き込む」ので、読み取り専用として扱えない (レプリカ・read-only 運用ができない)

下の [4](#-4-共有-writer-の待ちを踏まえた書き込みハンドラの整理) は*書き込みハンドラ*を想定しているが、
実際には読み取りハンドラも writer を取っている。`database.writer_wait` ヒストグラムにはこの払い出しぶんも混ざる。

- 方向: URL 用 UUID の払い出しを FUSE `mkdir` 側 (または `DirectoryCreated` の FsEvent worker) に寄せ、
  読み取り経路からは外す。既存データの補填は 1 回のマイグレーションか起動時バッチで。

## [~] 4. 共有 writer の待ちを踏まえた書き込みハンドラの整理

SQLite の書き込み接続を `Database::writer()` の 1 本にしたことで
`SQLITE_BUSY_SNAPSHOT` は消えたが、代わりに**長いトランザクションが他の書き手を
Mutex で待たせる**。`photo_store` のスキャン時 upsert 群や顔クラスタのマージが走っている間、
FUSE のメタデータ書き込み (= マウント全体) がその分待つ。逆も同じ。

**済み (2026-09-13)**: 待ち時間の計測を入れた。`Database::writer()` は取得待ちを
log2 バケットのヒストグラムに記録し、`GET /system/stats` の `database.writer_wait` が
acquisitions / total / max と p50・p90・p99 (バケット上限値) を返す。
単発で 500ms 以上待った場合は WARN ログを出す。

**残り**: その数字を見てから決める部分 — `api/` からストアを同期で呼ぶ **246 箇所** (うち
`spawn_blocking` は 13。2026-09-14 実測) のうち書き込みが重いものを `spawn_blocking` に寄せる、
大きなトランザクションを分割する。2026-09-12 の計測 (create→unlink p99 ≈ 3〜9 ms) では
問題になっていないが、**写真の大量スキャンと同時には測っていない**。

- 検証: 数千枚の写真スキャン中に FUSE の `unlink` p99 と `database.writer_wait` を並べて見る。
- 先に W-6 を直すと、読み取り由来の writer 取得が消えて計測がきれいになる。

## W-4. Google Drive バックエンドがブロッキング HTTP を async ハンドラから叩く

**場所** [storage/google_drive_backend.rs:6](../../apps/backend-rs/src/storage/google_drive_backend.rs#L6)
(`use reqwest::blocking::Client;`) / [:714-723](../../apps/backend-rs/src/storage/google_drive_backend.rs#L714-L723)

`MetadataStore` トレイトは全同期。`GoogleDriveBackend` はそれを実装し、
[main.rs:476-](../../apps/backend-rs/src/main.rs#L476) で `RoutingMetadataStore` の backend list に入る
= **`state.metadata` の一部になる**。

一方 API の 291 個の `async fn` ハンドラはストアを同期呼び出ししている
(`state.metadata.` / `state.photo_store.` の呼び出しは 246 箇所、うち `spawn_blocking` は 13)。
つまり gdrive 配下の inode に対する `lookup` / `readdir` / `get_inode` は、
**tokio のワーカースレッド上で同期の Google Drive API 往復をそのまま待つ**。

タイムアウトは `connect_timeout` 10 秒 / `timeout` **120 秒**。
`tokio::runtime::Runtime::new()` ([main.rs:642](../../apps/backend-rs/src/main.rs#L642)) は
ワーカー数 = CPU コア数なので、4 コア機なら **Drive が詰まった 4 リクエストでランタイム全停止**する。

- 方向: `reqwest` の `blocking` feature を落とし、gdrive クライアントを async にして
  バックエンド境界を `async_trait` にする。移行が重いなら、少なくとも gdrive に触れうる
  ハンドラを `spawn_blocking` に包み、`timeout` を 120 秒から現実的な値に下げる。
- 参考: `blocking` feature を必要としているのはこの 1 ファイルだけ (2 箇所)。

---

## API / データアクセス

## W-3. 写真系 8 箇所が「全件ロード + Rust 側 N+1 + Rust 側集計」 ★

**場所** `list_assets_for_index_catalog` の呼び出し 8 箇所 (2026-09-14 再確認) —
[photos/assets.rs:474](../../apps/backend-rs/src/api/photos/assets.rs#L474) /
[:513](../../apps/backend-rs/src/api/photos/assets.rs#L513) /
[photos/places.rs:44](../../apps/backend-rs/src/api/photos/places.rs#L44) /
[:121](../../apps/backend-rs/src/api/photos/places.rs#L121) /
[photos/settings.rs:137](../../apps/backend-rs/src/api/photos/settings.rs#L137) /
[shares.rs:2253](../../apps/backend-rs/src/api/shares.rs#L2253) / [:2437](../../apps/backend-rs/src/api/shares.rs#L2437) /
[:2463](../../apps/backend-rs/src/api/shares.rs#L2463)

`list_assets_for_index_catalog` は **LIMIT なし**で `photo_asset_view` を全件 SELECT する
([photo_store/assets.rs:626](../../apps/backend-rs/src/stores/photo_store/assets.rs#L626))。
このビューは 1 行ごとに相関サブクエリを 2 本 (`inode_paths` / `dir_entries`) 持つ
([0001_init.sql](../../apps/backend-rs/src/stores/migrations/0001_init.sql))。
そのうえ呼び出し側は 1 行ごとに `asset_visible()`
([photos/visibility.rs:7](../../apps/backend-rs/src/api/photos/visibility.rs#L7)) を回し、
これが `get_inode()` (= 3 クエリ) と `check_visible()` を引く。`check_visible` は非 admin かつ
ACL で拾えないディレクトリで `is_visible_via_descendants()` をさらに引く。
(初版は `asset_index_visible_for_user()` も引くと書いていたが、それを呼ぶのは別関数の
`asset_visible_in_photo_index()` のほう。)

最悪の例が **`GET /photos/summary`** ([assets.rs:505-521](../../apps/backend-rs/src/api/photos/assets.rs#L505-L521))。
返り値は `{"asset_count": N}` の整数 1 個だけなのに、

- 全アセット行を 36 カラム分マテリアライズ (5 万枚なら `String` 数十万個)
- ビューの相関サブクエリ 10 万回
- 可視性のために `get_inode` 5 万回 = SQL 15 万本

を毎回やる。`PhotoExplorer` はマウントのたびにこれを呼ぶ
([PhotoExplorer.tsx:252](../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx#L252))。

カメラ一覧 ([places.rs:44-](../../apps/backend-rs/src/api/photos/places.rs#L44))・撮影地一覧・ディレクトリ
ツリー ([assets.rs:474-](../../apps/backend-rs/src/api/photos/assets.rs#L474)) も同じ形で、
**SQL の `GROUP BY` 1 本で済む集計を Rust の `BTreeMap` でやり直している**。
`idx_media_metadata_camera` という索引まで用意されているのに使われていない。

- 方向: 件数は `SELECT COUNT(*)`、カメラ/撮影地は `GROUP BY` に寄せる。
  可視性は Rust の後段フィルタではなく、`inode_visibility` を JOIN した SQL 述語にする
  (既に `is_visible_via_descendants` が同テーブルを引いており、JOIN 可能な形になっている)。

## W-5. `GET /photos/assets` だけ、LIMIT/OFFSET の後に Rust で可視性フィルタしている

**場所** [api/photos/assets.rs:95-107](../../apps/backend-rs/src/api/photos/assets.rs#L95-L107) (`list_assets`)

```rust
limit: query.limit.unwrap_or(120),
offset: query.offset.unwrap_or(0),
...
let visible = assets.into_iter().filter(|a| asset_visible(&state, a, uid))...
```

SQL で 120 件取ってから Rust で可視性を落とす。結果:

- 見えない写真が混ざるユーザーには **1 ページの件数が 120 未満**になり、
  クライアントが「これ以上ない」と誤判定しうる。
- OFFSET は可視性フィルタ前の位置なので、**ページ境界で取りこぼし/重複**が起きる。
- 全部見えないブロックに当たると空配列が返り、実際にはまだ先にデータがある。
- レスポンス型 `PhotoAssetListResponse` ([photos/mod.rs:90](../../apps/backend-rs/src/api/photos/mod.rs#L90)) に
  `has_more` / `next_offset` がそもそも無い。

**残っているのはこの 1 経路だけ** — 隣の 2 ハンドラは既に対策済み:

- `search_photos` ([assets.rs:228-278](../../apps/backend-rs/src/api/photos/assets.rs#L228-L278))
- `get_album` ([albums.rs:88-136](../../apps/backend-rs/src/api/photos/albums.rs#L88-L136))

どちらも `MAX_SCAN_ROWS = 10_000` を上限に DB ページを読み足し、`has_more` を
「フィルタ後の件数」ではなく「DB が LIMIT いっぱい返したか」で決め、消費した DB オフセットを
`next_offset` として返している。

- 方向: `list_assets` を上の 2 つと同じ refill ループに揃える。ロジックは既にあるので、
  3 箇所の共通ヘルパに括り出すのが素直。
  本筋は可視性を SQL 述語 (`inode_visibility` の JOIN) に入れて LIMIT の前に効かせることだが、
  それは W-3 と同じ作業になる。

## W-2. ディレクトリ一覧が、サブディレクトリごとに全部分木を再帰集計する

**場所** [api/files.rs:82-91](../../apps/backend-rs/src/api/files.rs#L82-L91) →
[stores/metadata_store_sqlite.rs:1142](../../apps/backend-rs/src/stores/metadata_store_sqlite.rs#L1142)

`inode_for_response()` は返す inode がディレクトリなら毎回こうする。

```rust
if inode.kind == FileKind::Directory && storage_mode == Object {
    inode.size = state.metadata.get_recursive_size(inode.id).unwrap_or(0);
}
```

`get_recursive_size` は `WITH RECURSIVE under_dir(...)` で **部分木の全 inode を舐めて SUM** する。

`get_children` は子を bulk ロードしているので子取得自体は 1+2 クエリで済んでいるのに、
そのあと **サブディレクトリの数だけ部分木全走査**が走る。`/` に 20 個のトップディレクトリがあり
それぞれ 10 万ファイルなら、**一覧表示 1 回で 200 万行スキャン**。キャッシュも無効化もない。

同じ計算を `metadata_response` (単体 GET) も通る。

- 方向: ディレクトリの再帰サイズは (a) 一覧では返さず遅延取得の別 API にする、
  (b) `inode_sizes` のような集計テーブルを `dir_entries` の更新と同じトランザクションで維持する、
  (c) 最低でも ino ごとの TTL 付きキャッシュを置く、のいずれか。
  `inode_visibility` / `inode_paths` で既にマテリアライズ方式を採っているので、(b) が既存設計と整合する。

## W-12. ディスク使用量 API が木全体を JSON にして返す

**場所** [api/system.rs:603-670](../../apps/backend-rs/src/api/system.rs#L603-L670) /
[Dashboard.tsx:553](../../apps/frontend-web/src/components/Dashboard/Dashboard.tsx#L553)

`calculate_usage_recursive` は VFS ルートから**全ファイルを 1 個ずつ `serde_json::Value` にして
木構造ごと返す**。深さ制限も件数制限もない。100 万ファイルなら 100 万ノードの JSON。

さらに時定数が噛み合っていない (3 つとも 2026-09-14 に実測)。

| | 値 |
| --- | --- |
| サーバー側キャッシュ TTL (`DISK_USAGE_CACHE_TTL`) | 60 秒 |
| Dashboard の再取得間隔 (`fetchHeavyStats`) | 60 秒 |
| クライアント側タイムアウト | **5 秒** |

- ポーリング間隔 = TTL なので、**毎回キャッシュが切れた直後に取りに行く**設計になっている。
- 大きなツリーでは walk が 5 秒で終わらず、クライアントは必ずタイムアウトする。
  `spawn_blocking` はキャンセルされないのでサーバーは walk を続け、CPU だけ食う。
- single-flight がないので、ダッシュボードを複数タブ開くとその数だけ並行して全走査する。

- 方向: 深さ上限 (例: 3) と「上位 N + others」への集約をサーバー側でやる (フロントの
  `StorageTreemap` は既に `others` ノードを扱える)。TTL をポーリング間隔より十分長くし、
  同一 uid の計算中フラグで single-flight にする。クライアント側タイムアウトも実態に合わせる。

## W-16. サービス死活監視が毎リクエスト実プローブする

**場所** [api/service_health.rs:241](../../apps/backend-rs/src/api/service_health.rs#L241)

`GET /system/services` は**キャッシュなしで**全登録サービスに実 HTTP プローブを投げる
(`PROBE_TIMEOUT` = 2 秒、[service_health.rs:16](../../apps/backend-rs/src/api/service_health.rs#L16))。
Dashboard は `fetchVolatileStats` を **15 秒間隔**でポーリングする
([Dashboard.tsx:564](../../apps/frontend-web/src/components/Dashboard/Dashboard.tsx#L564))。

ダッシュボードを N タブ開くと 15 秒ごとに N × サービス数のプローブが飛ぶ。
1 リクエスト内のプローブは `join_all` で並列なのでリクエスト自体は最長 2 秒だが、
サービスが落ちていればタブの数だけそれが並ぶ。

- 方向: 5〜10 秒の TTL キャッシュ + single-flight。バックグラウンドで定期プローブし、
  エンドポイントは最新結果を返すだけにするのが素直。

## W-17. `get_children` にページングがなく、ストリーム版と二重実装

**場所** [api/files.rs:1063](../../apps/backend-rs/src/api/files.rs#L1063) と
[:1092](../../apps/backend-rs/src/api/files.rs#L1092)

- `get_children` と `get_children_stream` が、可視性フィルタと `inode_for_response` を含めて
  **ほぼ同一のロジックを 2 回書いている**。片方だけ直すと挙動が割れる。
- どちらにも **LIMIT / offset がない**。10 万エントリのディレクトリは全件が 1 レスポンスになる。
  フロントは仮想スクロール (`windowing.test.ts`) を持っているのでクライアントは耐えるが、
  サーバーは全件分の JSON をシリアライズし、W-2 の再帰集計も全ディレクトリ分走る。

- 方向: 共通部分を 1 つのイテレータに括り、SSE 版はそれを流すだけにする。ページング (cursor) を足す。

## W-7. MIME 判定が 2 実装あり、経路で Content-Type が変わる

**場所** [api/files.rs:664-745](../../apps/backend-rs/src/api/files.rs#L664-L745) (手書き `match` **71 腕**)
vs `mime_guess` を使う 9 箇所
([webdav.rs:1161](../../apps/backend-rs/src/api/webdav.rs#L1161),
[:1254](../../apps/backend-rs/src/api/webdav.rs#L1254),
[shares.rs:750](../../apps/backend-rs/src/api/shares.rs#L750),
[:3109](../../apps/backend-rs/src/api/shares.rs#L3109),
[pages.rs:344](../../apps/backend-rs/src/api/pages.rs#L344),
[:427](../../apps/backend-rs/src/api/pages.rs#L427),
[files.rs:3014](../../apps/backend-rs/src/api/files.rs#L3014),
[ai_chat/fs_helpers.rs:946](../../apps/backend-rs/src/ai_chat/fs_helpers.rs#L946),
[stores/media_metadata.rs:936](../../apps/backend-rs/src/stores/media_metadata.rs#L936))

`mime_guess` は依存に入っているのに、**メインのファイル配信 `/api/fs/files/{uuid}` だけが
手書きテーブルを使う**。したがって同じファイルでも

- Web UI 経由 → 手書きテーブルの判定
- WebDAV / 共有リンク / 公開ページ経由 → `mime_guess` の判定

で `Content-Type` が変わる。手書き側にない拡張子は `application/octet-stream` になるため、
「Web UI ではプレビューできないが共有リンクでは開ける (逆も)」という再現しにくい差が出る。

- 方向: `mime_guess` に一本化し、手書きテーブルは `mime_guess` が外す既知の例外
  (`.pmx` → `application/x-mmd-model` のような独自型) だけを上書きする薄い層に縮める。

---

## セキュリティ

`audit-2026-09-06.md` / `audit-2026-09-07.md` → `audit-remaining-2026-09-10.md` の系譜。
項目番号の括弧内は元レポートの番号 (`B-n` = 09-07 の新規発見、それ以外 = 09-06)。

## [~] 12. 内部トークン: AI ノード用と backend ワーカー用でトークンが同じ ★ (B-1)

重要度: 中 (2026-09-13 に公開経路からの悪用は塞いだ。残りは AI ノード侵害時の被害範囲)。

**済み**: Caddy の公開サイトが全リバースプロキシで `header_up -X-Internal-Token` /
`-X-User-ID` / `-X-User-Is-Admin` を剥がすようになり、`auth_middleware` の内部トークン分岐は
[`util::internal_caller_check`](../../apps/backend-rs/src/api/util.rs#L294) で「プロキシ経由
(`X-Forwarded-*` / `Forwarded` を持つ)」と「ループバック / プライベート帯 / CGNAT 以外のピア」を
403 で拒否する。つまり `curl -H 'X-Internal-Token: ...' -H 'X-User-ID: 0' https://<app>/api/fs/files` は通らない。

2026-09-13 に dev で実測: Caddy 経由で `X-Internal-Token` + `X-User-ID: 0` を付けた
`/api/fs/user/info` は、Caddy の剥がし前でもバックエンドのガードで **403**、
剥がした後は素の未認証扱いで **401**。同じトークンをループバックから直接出せば **200** のまま
(ワーカーは動く)。アプリ本体と公開共有経路も通常どおり応答する。

**残り**: 同じ `FS_INTERNAL_API_TOKEN` が AI ゲートウェイ・分離 AI ノード・各ワーカーに配られており、
内部トークンを持つ呼び出し元は `X-User-ID` を自由に指定できる (指定しなければ `0` = 事実上の
スーパーユーザー)。プライベート網の中からは今も有効なので、**AI ノード 1 台の侵害 =
全ユーザーのファイルへの管理者アクセス**のままである。

- 方向: AI ノード向けトークン (`FS_AI_INTERNAL_API_TOKEN` など。2026-09-14 時点で未定義) を分け、
  そちらでは `X-User-ID` の指定を許さず uid 0 にも落とさない。
- 前提として要る変更: ai-worker は現在 `X-User-ID` を一切送らず、暗黙の uid 0 で
  [`GET /config`](../../apps/backend-rs/src/api/config.rs#L170) (admin 必須) を読んでいる
  ([`ai_worker_common.backend_headers`](../../apps/ai-worker/ai_worker_common.py#L175) に
  `user_id` を渡す呼び出し元は 0 箇所 — 唯一の呼び出しは
  [:201](../../apps/ai-worker/ai_worker_common.py#L201) の `backend_headers()`)。
  AI トークン用に「設定読み取りだけ許す」経路が要る。
  `rag_index_worker` は明示的に `X-User-ID: 0` を送っている
  ([backend.rs:76](../../apps/backend-rs/src/workers/rag_index_worker/backend.rs#L76))。

## W-15. 認証なし公開経路が、所有者になりすまして内部ハンドラを呼ぶ

**場所** [api/shares.rs:1257](../../apps/backend-rs/src/api/shares.rs#L1257) と、その **11 箇所**の呼び出し
(1253 / 1676 / 1713 / 1745 / 2702 / 2724 / 2743 / 2982 / 3150 / 3214 / 3243)

```rust
fn make_fake_user_headers(headers, uid) -> HeaderMap {
    fake_headers.insert("X-User-ID", uid);   // = share.created_by
    ...
}
```

共有リンク (無認証) のハンドラが、**共有作成者の uid を詐称したヘッダを合成して**内部ハンドラを呼ぶ。
権限の境界は、呼ぶ前にスコープ検査をしたかどうか**だけ**で決まる。1 箇所が検査を忘れれば、
共有リンクの閲覧者が作成者の全ファイルにアクセスできる。

[shares.rs:1226-1255](../../apps/backend-rs/src/api/shares.rs#L1226-L1255) の
`resolve_public_share_target` に共通ヘルパを作る努力はされているが、
すべての呼び出しがそれを通っているわけではない (11 箇所のうちそこを通るのは 1 箇所)。

- 方向: 「スコープ検査済み」を型で表す (検査を通過した時だけ生成できる `ScopedShare` のような
  値を要求する)。同じ発想の `AuthUid` / `VisibleInode` extractor は 2026-09-13 に
  [api/util.rs:58](../../apps/backend-rs/src/api/util.rs#L58) /
  [:90](../../apps/backend-rs/src/api/util.rs#L90) へ実装済みなので、構想ではなく
  「共有経路にも同じ型を通す」作業になっている。
- **ただし普及はまだ**: 2026-09-14 実測で `VisibleInode` の使用は 5 箇所
  ([media_meta.rs:241](../../apps/backend-rs/src/api/media_meta.rs#L241) / [:337](../../apps/backend-rs/src/api/media_meta.rs#L337) /
  [:348](../../apps/backend-rs/src/api/media_meta.rs#L348) / [shares.rs:3492](../../apps/backend-rs/src/api/shares.rs#L3492) /
  [:3507](../../apps/backend-rs/src/api/shares.rs#L3507))、`AuthUid` は定義以外**使用 0 箇所**。
  型はあるが、まだ「これを通れば安全」と言える状態ではない。

## [~] 17. フロントの推移依存に残る既知脆弱性 (B-11 / 8-3)

重要度: 低。**Rust 側は 2026-09-13 に完了** — `cargo audit` を導入し、修正版のある脆弱性を 0 件にした
(crossbeam-epoch 0.9.21 / quinn-proto 0.11.17 へ更新、`sevenz-rust` 0.6 → 維持されている
`sevenz-rust2` 0.22 へ移行)。修正版の無い 2 件 (RUSTSEC-2023-0071 / RUSTSEC-2025-0040) だけ理由付きで
[`apps/backend-rs/.cargo/audit.toml`](../../apps/backend-rs/.cargo/audit.toml) に除外してあり、
CI の cargo audit ジョブは失敗扱い (新規混入を止める)。

**残り**: `pnpm audit --prod` が critical 1 / high 50 / moderate 42 / low 7 (2026-09-13 実測)。
実行時依存の直接更新 (axios / js-yaml / mermaid) は済んでいて、残りは
monaco-editor → dompurify、webtorrent → ws / engine.io といった**推移依存**なので、
親パッケージが上がるまで下がらない。

- 方向: 親パッケージの更新を待つか、`pnpm.overrides` で個別に上書きして動作確認する。
  後者はビューア (Monaco / WebTorrent) の実機確認とセットでないと判断できない。
  CI の pnpm audit ジョブは当面 `continue-on-error: true` のまま
  ([ci.yml:120-123](../../.github/workflows/ci.yml#L120-L123))。

---

## AI / RAG

## W-8. AI チャットのプロンプトが日本語固定で、i18n を無視している

**場所** [ai_chat/prompt.rs:226-249](../../apps/backend-rs/src/ai_chat/prompt.rs#L226-L249) /
[:381](../../apps/backend-rs/src/ai_chat/prompt.rs#L381) /
[:150-158](../../apps/backend-rs/src/ai_chat/prompt.rs#L150-L158)、
フロント側 [AIChat.tsx:667-710](../../apps/frontend-web/src/components/AIChat/AIChat.tsx#L667-L710) /
[:1034-1038](../../apps/frontend-web/src/components/AIChat/AIChat.tsx#L1034-L1038)

```rust
"あなたは社内向けのRAG/メディア操作アシスタントです。... 返答は自然な日本語で簡潔に。"
```

アプリには ja/en の完全な i18n (両ロケール **1,878 キー**で差分 0。2026-09-14 実測) と
`FS_DEFAULT_LANGUAGE` 設定 ([common/config.rs:314](../../apps/backend-rs/src/common/config.rs#L314))、
ユーザー単位の言語切り替えがあるのに、**AI チャットだけがそれを一切参照していない**
(`apps/backend-rs/src/ai_chat/` で `language` を読むのは SearXNG のツール引数だけ)。
英語 UI のユーザーが英語で質問しても日本語で返ってくる。

フロント側も承認フローの再開プロンプト (`buildOperationResumeRequestText` /
`buildOperationFollowUpText`) と添付ファイルの前置きを日本語リテラルで組み立てているので、
バックエンドを直しても片方が残る。

- 方向: 言語をリクエストコンテキスト (セッション or `Accept-Language`) から渡し、
  プロンプトの言語指示部分だけ差し替える。フロントの `buildOperationResumeRequestText` 等も
  `t()` 経由にする。
- 併せて: 真に未翻訳のリテラルは 9 ファイル 30 行。
  実害があるのは [PublishSection.tsx:244](../../apps/frontend-web/src/components/FileExplorer/Sidebar/PublishSection.tsx#L244) /
  [:324](../../apps/frontend-web/src/components/FileExplorer/Sidebar/PublishSection.tsx#L324) の `'公開'` ボタンと、
  [FileDetailsSidebar.tsx:780](../../apps/frontend-web/src/components/FileExplorer/FileDetailsSidebar.tsx#L780) の
  `window.alert('削除に失敗しました: ...')`。
  なお `t('key', '日本語デフォルト')` 形式の 181 箇所は**全キーが translation.json に存在する**ので無害
  (`translationKeys.test.ts` が守っている)。

## W-20. ai-worker が画像を base64 JSON で受け渡している

**場所** [ai-worker/main.py:37](../../apps/ai-worker/main.py#L37) (`image_b64: str`) /
[:250](../../apps/ai-worker/main.py#L250) / [:290](../../apps/ai-worker/main.py#L290)

OCR も顔解析も `{"image_b64": "..."}` の JSON で画像を受ける。2026-09-13 にバッチ入力
(`images: [...]`) が入ったが、要素ごとに base64 なのは変わっていないので、
1 リクエストあたりの往復サイズはむしろ増えた。

- base64 で **33% のサイズ増**
- FastAPI/pydantic が JSON 全体をパースするのでピークメモリは (元サイズ × 約 2.33)
- デコード結果をまた一時ファイルに書いてから渡している
  ([`_decode_image_payload`](../../apps/ai-worker/main.py#L114) → `NamedTemporaryFile`)

12MP の写真 1 枚 ≈ 5MB なら 1 リクエストで 17MB 前後を JSON として往復する。
写真インデックスはバッチで回るので、ここは素直に効く。

なお `asyncio.to_thread` + `_INFERENCE_LOCK` で推論をイベントループから外している点は
正しく書けており、ai-worker 自体の構造は他より素直。

- 方向: `multipart/form-data` か raw `application/octet-stream` に変更し、
  `UploadFile` としてストリームでファイルに落とす (base64 デコードと中間 `bytes` が両方消える)。

## [~] 5. 内容が変わっていない再インデックスで GPU 段をやり直す

**済み (2026-09-13)**: リネーム・移動は `rag_index` ではなく `rag_repath` を積むようになった。
ファイル名は `build_path_only_unit` ([units.rs:338](../../apps/backend-rs/src/workers/rag_index_worker/units.rs#L338)) が
作る `metadata` ユニット 1 個だけが持ち、
[`unit_embedding_text`](../../apps/backend-rs/src/workers/rag_index_worker/qdrant.rs#L36) も
各ユニットの `search_text` も名前を含まない。したがってリネームは Qdrant の
`set_payload` + そのユニット 1 個の再埋め込みで済み、whisper とフレームキャプションは走らない。
拡張子が変わったときだけは取り込みパイプラインの選択が変わるので従来どおり再インデックスする。

**残り (方向 b)**: 内容が変わっていない再インデックス全般 (イベント取りこぼしの再処理など) では、
[`persist_media_transcription`](../../apps/backend-rs/src/workers/rag_index_worker/units.rs#L847) が
保存した文字起こしを読み戻さず whisper をやり直す。フレームキャプションも同じ。

- 前提として要る変更: 現状 `media_metadata_event_worker` は `FileModified` を
  `MediaWorkItem::Upsert` に落とすだけで `media_transcriptions` 行を消さない
  ([media_metadata_event_worker.rs:54](../../apps/backend-rs/src/workers/media_metadata_event_worker.rs#L54)。
  消すのは削除・inode 消失・非メディア化の 3 経路だけ)。
  blob と inode は 1:1 で**内容を上書きしても uuid は変わらない**ため、無条件に読み戻すと
  古い文字起こしを再利用してしまう。先に「内容が変わったら文字起こしを無効化する」経路が要る。
- 方向: 上を入れたうえで、再インデックス時に
  [`get_transcription_by_uuid`](../../apps/backend-rs/src/stores/media_metadata.rs#L252) と
  既存フレームキャプション payload を読み戻し、GPU 段を飛ばす。

## [~] 8. 既定値・しきい値の調整余地 (モデル / score_threshold)

**済み (2026-09-13)**: `AI_OLLAMA_NUM_CTX=auto` が常に最大値 32,768 を要求していたのを、
名前どおり `/api/show` の `model_info.<arch>.context_length` からモデル自身の
コンテキスト長を読み、`AI_OLLAMA_NUM_CTX_MIN` (既定 8,192) 〜 `MAX` (既定 32,768) に
クランプする実装にした ([ai_chat/config.rs:77-103](../../apps/backend-rs/src/ai_chat/config.rs#L77-L103)。
読めなければ従来どおり最大値)。

**残り (実機材と実データでの判断が要る)**:

- ビジョン既定 `llava:7b` は日本語キャプションの品質が低い。定義は 4 箇所に複製されている —
  [`ai_chat/mod.rs:44`](../../apps/backend-rs/src/ai_chat/mod.rs#L44)、
  [`rag_index_worker/config.rs:19`](../../apps/backend-rs/src/workers/rag_index_worker/config.rs#L19)、
  [`common/app_config.rs:88`](../../apps/backend-rs/src/common/app_config.rs#L88)、
  [`bootstrap/setup.rs:377`](../../apps/backend-rs/src/bootstrap/setup.rs#L377)。
  [`select_caption_model`](../../apps/backend-rs/src/workers/rag_index_worker/ollama.rs#L221) は
  差し替え対応済みなので `qwen2.5-vl:7b` 等へ既定を寄せる価値があるが、既定を変えると
  全環境で新しいモデルの pull が要るのでユーザー判断。
- Qdrant に `score_threshold` が無く常に `limit` 件返る (`grep -rn score_threshold` が 0 件)。
  加点 ([`"filename" => 0.18` など](../../apps/backend-rs/src/ai_chat/rag_search.rs#L1103)) は
  手調整の定数で dense_score 0〜1 の中では大きい。閾値と軽量 cross-encoder リランカの検討余地。
  実データで効果を測らないと閾値は決められない。

---

## バックエンド構造

## [~] 26. 環境変数の直接読み取りが 172 箇所 (3-7)

レジストリのずれ (旧「併せて」の半分) は 2026-09-13 に解消し CI で検査するようにした
(下記)。**残っているのは Rust 側の読み方**だけ。

`QDRANT_URL` / `FS_INTERNAL_API_TOKEN` などを複数箇所で個別に `std::env::var`
(**172 箇所**、2026-09-14 実測。監査当時の「164」「167」はどちらも古い)。
`OnceLock` でキャッシュしている例
([`api/util.rs:184`](../../apps/backend-rs/src/api/util.rs#L184) `physical_storage_acl_bypass_enabled`)
と毎回 `environ` を線形探索している例
([`ai_chat/trace.rs:200`](../../apps/backend-rs/src/ai_chat/trace.rs#L200) `trace_enabled()` は
チャットのイベントごとに呼ばれる) が混在している。

- 残作業: 起動時に 1 回パースして `ApiState` に載せ、ハンドラ/ワーカーからは
  そこを見る。`std::env::var` が残ってよいのは起動前 (`main` / `*_from_env`) だけにする。
- 済 (2026-09-13): `settings_table` と実装のずれを 0 にし、
  [`scripts/check-settings-registry.sh`](../../scripts/check-settings-registry.sh) を
  CI ([`ci.yml` の `registry` ジョブ](../../.github/workflows/ci.yml#L80)) で回すようにした。検査は
  (a) コードが読む env 名 ⊆ 表 ∪ 許可リスト、(b) 表 ⊆ 参照される名前、
  (c) 名前を静的に決められない呼び出しが許可リストで説明済みか、の 3 方向。
  読み出しヘルパ (`env_string` / `env_usize` / `get_oidc_param` など 15 個) は
  決め打ちせず実コードから導出する。表に載せない名前は
  [`scripts/settings-registry-allow.txt`](../../scripts/settings-registry-allow.txt) に理由付きで置く。

## W-19. リポジトリ・スクリプトの衛生

**2026-09-14 に 3 件削除済み** (不在を再確認): リポジトリ直下の `node_modules/` (15MB、対応する
`package.json` がなく、どのワークスペースからも参照されていなかった)、
`apps/backend-rs/ai_chat_trace.log` (870KB、旧 W-9 の産物)、
`apps/backend-rs/system_config.db` (root 所有だが `config` 表 0 行の空ファイル)。

| 残り | 内容 |
| --- | --- |
| `apps/backend-rs/branding.__root_backup/` | root 所有 (755、7月25日) のファビコン一式のバックアップ。中身は git 追跡下の `apps/backend-rs/branding/` と同じ 9 ファイルなので捨ててよいが、**ディレクトリ自体が root 所有のため削除に `sudo` が要る**: `sudo rm -rf apps/backend-rs/branding.__root_backup` |

**再発の原因** (未修正、判断が要る): 環境変数が無いとき、システム設定 DB は
[main.rs:162-166](../../apps/backend-rs/src/main.rs#L162-L166) で `current_dir().join("system_config.db")`
に落ち、ブランディング資産は [config_store.rs:38-42](../../apps/backend-rs/src/stores/config_store.rs#L38-L42)
でその隣の `branding/` に作られる。つまり `FS_SYSTEM_CONFIG_DB` / `RAG_DATA_DIR` を指定せずに
`cargo run` すると、また作業ツリーに生成物ができる。

- 方向: この CWD フォールバックをデータディレクトリ配下に寄せる。ただし**既存の dev 環境の
  設定 DB の置き場が変わる**ので、移行をどうするか決めてから。

## W-21. 細かいもの

数値はすべて 2026-09-14 実測。

- **`clippy --all-targets` が 152 警告**。内訳上位は `too_many_arguments` 39 /
  `taken reference of right operand` 12 / `the borrowed expression implements the required traits` 11 /
  `casting to the same type` 8 / `collapsible_if` 6 / `field assignment outside of initializer` 6。
  `compiling a regex in a loop` は 0 (2026-09-14 に `OnceLock` へ出して解消)。CI では潰すまで non-fatal。
- **`unwrap()` 709 / `expect()` 92。** `lock().unwrap()` は 2026-09-13 の parking_lot 移行で
  **0** になったので、ロック取得起因のパニックはもう無い。残りは大半が `Mutex` 以外。
- **`eprintln!` / `println!` 10 に対し `tracing` マクロ 248** (`35f36b3` で tracing へ一本化。
  残るのはテストの文字列・`pe_icon` のベンチ出力・`logging.rs` の説明コメント)。
- **RAG インデックスワーカーが 2 秒間隔で HTTP ポーリング** —
  [rag_index_worker/mod.rs:694](../../apps/backend-rs/src/workers/rag_index_worker/mod.rs#L694) の
  `IDLE_POLL_SECONDS = 2` (`tasks/claim` を叩く)。
  アイドル時でも 1 日あたり約 43,200 リクエスト。キューは SQLite なので、
  long-poll (サーバー側で数十秒待つ) にすれば同じ応答性でリクエスト数を 2 桁減らせる。
- **`sortedFiles` が 2 回ソートしている** —
  [FileExplorer.tsx:1832](../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L1832) で
  ソートしたあと [:1853](../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L1853) で
  もう一度ソート。JS の sort が安定なので結果は正しいが、意図 (「ディレクトリ優先 → 指定キー」) が
  読み取りづらく、比較コストも 2 倍。さらに比較関数の中で `new Date(aVal).getTime()` を
  毎回生成しており、`mtime` ソートは O(n log n) 個の `Date` を確保する。
  → 比較キーを事前計算して 1 回のソートにする。
- **`vite.config.ts:166` の `define: { 'process.env': {} }`** — 全ソースの `process.env` を
  空オブジェクトに置換する。`process.env.NODE_ENV` を見るライブラリが production 判定を失うため、
  開発版のコードがバンドルに入る可能性がある。`process.env.NODE_ENV` は個別に定義した方が安全。

---

## フロントエンド構造

## [~] 28. 巨大コンポーネントの残り (3-11)

09-10 時点の 3 つは `FullPreviewOverlay.tsx` **3,848 → 2,037 行 / useState 20**、
`FileExplorer.tsx` **3,017 → 2,753 行 / useState 44 → 37** (`utils/useSidebarFileDetails.ts` ほか)、
`PhotoExplorer.tsx` **2,552 → 1,949 行 / useState 45 → 34**
(`utils/useGalleryZoom.ts` / `PhotoFilterBar.tsx`) まで縮んだ。3,000 行超は 0 のまま。
ただしこの表は 09-10 に挙げた 3 つだけを追っていたので、同じくらい大きいのに載っていない
ファイルが 2 つある: [`AIChat.tsx`](../../apps/frontend-web/src/components/AIChat/AIChat.tsx)
**2,875 行 / useState 12**、[`PeopleWorkspace.tsx`](../../apps/frontend-web/src/components/Photos/PeopleWorkspace.tsx)
**2,591 行 / useState 25**。前者は状態ではなく JSX とロジックが長い型。

| ファイル | 行数 | useState | useRef |
| --- | --- | --- | --- |
| [`AIChat.tsx`](../../apps/frontend-web/src/components/AIChat/AIChat.tsx) | 2,875 | 12 | 19 |
| [`FileExplorer.tsx`](../../apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx) | 2,753 | 37 | 38 |
| [`PeopleWorkspace.tsx`](../../apps/frontend-web/src/components/Photos/PeopleWorkspace.tsx) | 2,591 | 25 | 3 |
| [`FullPreviewOverlay.tsx`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx) | 2,037 | 20 | 24 |
| [`PhotoExplorer.tsx`](../../apps/frontend-web/src/components/Photos/PhotoExplorer.tsx) | 1,949 | 34 | 13 |

(2026-09-14 実測。`useState` / `useRef` は `grep -oE '\buseState[<(]'` で数えた実呼び出し数。)

### `PhotoExplorer.tsx` のクラスタ分析 (2026-09-13、44 useState / 14 useRef を全件分類)

切り出し済みは**ギャラリー拡大**
([`utils/useGalleryZoom.ts`](../../apps/frontend-web/src/components/Photos/utils/useGalleryZoom.ts)、
状態 3 + 約 200 行) と**絞り込み**
([`PhotoFilterBar.tsx`](../../apps/frontend-web/src/components/Photos/PhotoFilterBar.tsx)、502 行) の 2 つ。
前者は他クラスタとの結合が `activeFocusPerson` 1 つ
(`<main ref={galleryScrollRef}>` が人物詳細と通常ギャラリーで別ノードになるため、
リスナーの貼り直しに要る) しかなく、外から読まれるのが倍率 1 つだけだったため最初に切った。

後者 (2026-09-13) は予告どおり**フックではなくコンポーネント**として出した。13 状態のうち
`PhotoFilterBar` に閉じられたのは表示だけの 2 つ (`personPickerOpen` / `cameraInputFocused`
と、ピッカーの外クリック effect) で、**残り 11 は親に残した**:

- 値 9 つ (`query` / `camera` / `aiSearch` / `dateFrom` / `dateTo` / `gpsBounds` /
  `selectedPersonIds` / `personMatch` / `selectedClusterId`) は `buildAssetSearchPayload` ・
  `assetFilterSnapshot` (SSE 差分の再判定) ・ `photoEventQuery` (購読スコープ) が同じ値を読む。
  9 本の useState を `PhotoFilterValues` 1 つにまとめ、`values` + `onChange(patch)` の 2 prop で渡す
  (親側は分割代入で個々の名前に戻すので、依存配列の粒度は前と同じ)。
- `cameraOptions` は親の初期ロードと SSE (`scan_completed` / `asset_changed` / `asset_deleted`) が
  更新するので prop。子に移すと検索タブを開くまで `/cameras` を叩かなくなり、挙動が変わる。
- `mapPickerOpen` は `<MapAreaPicker>` が `<main>` の外 (親のレイアウト) に居るため親。子に移すと
  タブを離れるたびにモーダルが unmount され、再オープン時に `/places` を取り直す。

結果: props 9 個 / 親の useState 44 → 34 / 行数 2,345 → 1,949。残りは結合の少ない順:

| クラスタ | 状態 | 規模 | 他クラスタへの依存 |
| --- | --- | --- | --- |
| 重複削除 | `duplicateDeleteGroup` / `duplicateKeepIds` / `duplicateDeleting` | 約 55 行 | `deleteDuplicateSelection` 1 関数の中だけで similar / assets / people / error に触る。小さいが素直 |
| ライトボックス | `detail` / `previewAsset` / `previewItems` / `regeneratingPreviewIds` (+ 履歴 ref 3) | 約 370 行 | popstate 復元 effect が people / nav と深く絡む |
| 人物・顔 | `people` / `clusters` / `personAssets` / `activePersonId` / `activeClusterId` / `personNameDraft` / `personNameSaving` / `personMerge*` ほか (13) | 約 500 行 | nav / selection / lightbox / assets |
| 資産読み込み + ページング | `assets` / `assetTotalCount` / `loading` / `loadingMoreAssets` / `hasMoreAssets` (+ ref 5) | 約 140 行 | 絞り込みのペイロード生成と一体で、分けると往復が増える |
| SSE (`handlePhotoEvents`) | ref 2 | 約 175 行 | assets / people / lightbox / similar / filters / nav の**全部**。依存配列 15。切らない |
| 選択 | `photoSelectionMode` / `selectedPhotoIds` | — | ジェスチャ層は `usePhotoMultiSelect.ts` に切り出し済み。残っているのは store だけ |
| `error` | 1 本 | — | 書き込み 19 箇所の共通シンク。単独では切れない |

- 次の 1 手: 残るうち素直に切れるのは**重複削除** (状態 3 / 約 55 行) だけで、利得も 55 行と小さい。
  **人物・顔** (13 状態 / 約 500 行) は nav・ライトボックス・資産読み込みと相互に呼び合うので、
  「人物詳細を別ビューにする」再設計を伴わないと、切っても親子の往復が増えるだけになる。
  1,949 行 / 34 useState は「クラスタ分割で減らせる分はほぼ出し切った」水準と見ている
  (残る 34 の内訳: 人物・顔 12 / 資産とページング 5 / ライトボックス 4 / 重複削除 3 / 選択 3 /
  絞り込みの親側 3 / タブとナビ 2 / `similarGroups` と `error` 2)。
- `FileExplorer.tsx` 側は塊を出し切ったので、次に切るなら
  プレビュー / アップロード / URL 履歴のいずれかを改めて分析してから。

## W-18. `swr` が 1 ファイルでしか使われていない

**場所** [FileDetailsSidebar.tsx:14](../../apps/frontend-web/src/components/FileExplorer/FileDetailsSidebar.tsx#L14)

`swr` が依存に入っている ([package.json:89](../../apps/frontend-web/package.json#L89)) が、
`import useSWR` はこの 1 箇所だけ。
残り **360 箇所**の `useEffect` は手書きの fetch + `useState` で、
重複排除・再検証・キャッシュの方針がコンポーネントごとにばらばら。

`lib/api/client.ts` のリトライ/エラー正規化層は良くできているので、
「どう呼ぶか」は揃っているが「いつ呼ぶ・結果をどう共有するか」が揃っていない。

- 方向: `swr` に寄せて共有キャッシュを効かせるか、使っていないなら依存を落として
  手書き方式に統一する。どちらでもよいが、**1 ファイルだけ別方式**という現状が一番よくない。

## [-] ⏸ 10. 140 桁超の行が 1,439 行 (インラインスタイル由来)

> ⏸ 2026-09-13: 本文どおり「長さそのものを目的に着手しない」。33 のビューア段階移行と同時に処理する。

`Dashboard.tsx` 103 行 / `VensimPreview.tsx` 91 行 / `UnifiedConfigForm.tsx` 89 行ほか
(2026-09-14 実測。`awk 'length>140'` を `src/**/*.ts(x)` に当てた総数 1,439、
うち `style={{` を含む行が 966 = **67%**)。
つまりこれは独立した問題ではなく `style={{}}` **3,596 箇所**の見え方。

**先に決着がついていること (蒸し返さない)**:

- **インラインスタイルの全面 CSS 化はやらないと決めてある** (2026-09-10 の第 2 巡、下の
  [フロントエンド設計](#フロントエンド設計) 節の「決着済みの判断」/ [[component-class-vocabulary]])。
  `padding` の上書き約 50 箇所は 3 段階が drift したのではなく最初から場当たりで、
  段階を決めて当てるとボタン約 50 個を目視でしか検証できない。
  ビューア 28 個のアイコンボタンはダーク固定の段階移行と同時にやるべき。
  2026-09-12 の監査が同じ提案を再掲したが、判断は理由ごと有効と再確認した
- 代わりに**共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけ**を
  処理した。ビューアの全面ステータスパネルを `.viewer-status`
  (+ `--stacked` / `--padded` / `--overlay`) に集約し 28 箇所を置換
- `flex: 1` のような **1 プロパティの繰り返しはクラス化しない**。
  ユーティリティクラス層の新設になり、現行の設計判断と別物になる
- **Prettier / `max-len` の導入も採らない**。どちらも未導入で (確認済み)、今から入れると
  フロント全体が再フォーマットされ `git blame` が潰れる

- 方向: 残りはビューアのダーク固定を解除する段階移行 (33) と同時に片付ける。
  長さそのものを目的に着手しない。

---

## フロントエンド設計

`frontend.md` (`frontend-progress.md` / `frontend-followup.md` / `frontend-remaining.md` /
`frontend-style-audit.md` を 2026-09-10 に統合したもの) を 2026-09-13 にコードと突き合わせ、
着手可能だったもの — 理由の消えた eslint-disable 8 件、react-hooks の警告 56 件、z-index の
第 2 の帯 — を修正 (commit `f42279b` / `06de005` / `eb8d514`) したうえで削除した。
ここには**未実装のもの**と、**意図的に見送った判断とその理由** (再監査で蒸し返さないため) を残す。

**到達点 (2026-09-14 実測)**: `pnpm lint` **0 error / 257 warning** (全て `no-explicit-any`、
baseline 55 ファイル内) ・ `pnpm test` **24 ファイル** (2026-09-13 時点で 375 ケース全パス。
vitest はコンテナ内でしか回せないので今回はファイル数のみ再測) ・ 外部 CDN 実行時依存 0
(`src/` に `cdn.*` / `unpkg` / `esm.sh` の参照 0 件。EmulatorJS だけは 2026-09-13 まで実行時に
`cdn.emulatorjs.org` を読んでいた。`public/emulator.html` を vendoring 済みの
`public/emulatorjs/` に向け、ライブラリ自身が持つ CDN 経路 2 つも `fetch` /
`XMLHttpRequest.open` の差し替えで同ファイルから遮断した) ・
`/api/` リテラル / `axios` 直 import / 生 `fetch` 0 (ESLint で禁止) ・
未定義トークン参照 / 未定義 `className` / 潰れたホバー 0 (テストで固定) ・
`style={{` **3,596** 対 `className=` **737** ・ 3,000 行超のコンポーネントは 0 (上の 28)。

**退行を止めている機構 (消さないこと)** — 新しい指摘を入れるときは、まずこの表のどれかで
機械的に捕まえられないかを見る (全ファイル 2026-09-14 に存在を確認):

| 機構 | 守っている不変条件 |
|---|---|
| `theme/__tests__/tokens.test.ts` | 全 `var(--x)` に書き手がいる / 両テーマが同じ集合を宣言 / 宣言した色は必ず参照される / 二重宣言なし / `--z-*` に同値なし・宣言順が昇順 |
| `theme/__tests__/contrast.test.ts` | 文字と背景のトークン組み合わせのコントラスト (両テーマ、半透明は下地に合成して計算) |
| `theme/__tests__/styleConventions.test.ts` | インラインがクラスの `:hover` を潰していない / `className` に定義がある / パーサ健全性 (JSX を TS のパーサで読む。正規表現版は「該当 0 件」と偽報告した) |
| `locales/__tests__/translationKeys.test.ts` | 静的キーの en/ja 存在と両 catalog の一致 (現在 1,878 キー、差分 0) |
| `Viewers/__tests__/registry.test.ts` | 拡張子索引が旧来の線形走査と全既知拡張子で一致 (宣言漏れの検出) |
| `config/__tests__/externalServices.test.ts` | `FS_EXTERNAL_SERVICES` の正規化: `services` 無し (旧設定 / バックエンド既定) は全 on、明示 `false` だけ off、master off が常に勝つ。外部送信の宛先はこの 1 モジュールに集約 (設定画面の「外部送信が発生する機能」と `MediaInfoSheet` の OSM 埋め込みも同じスイッチ) |
| `Viewers/__tests__/iframeSandbox.test.ts` | 全 `<iframe>` に `sandbox` があるか、直前行に `no-sandbox:` の理由がある / 理由付き 5 ファイルを明示列挙 (PDF 3: Chrome は sandbox 属性のある frame で内蔵ビューアを起動しない — Chrome 139 で実測 / Collabora / scratch-gui) / 両方付きは不許可 |
| `utils/__tests__/fileExtensions.test.ts` | 拡張子表の重複・大文字混じり・ビューア間の競合一覧 (インラインスナップショット) |
| `preview-runtime/__tests__/reactEntry.test.ts` | 自己ホスト React エントリの re-export 列挙漏れ |
| `eslint.config.js` | `/api/` リテラル禁止 / `axios` 直 import 禁止 / 生 `fetch` 禁止 (`src/lib/api/**` のみ除外) / `react-hooks` 3 ルールと Unused eslint-disable は `error` / `react-refresh/only-export-components` は `error` (context は `<Name>Context.ts` + `<Name>Provider.tsx` に分ける) / `no-explicit-any` は `eslint.any-baseline.json` (55 ファイル) の**外**で `error` — 締めるときは baseline から消す、足すのは禁止 |

**決着済みの判断 (蒸し返さない)**:

- **`style={{}}` 3,596 箇所の全面 CSS 化と寸法トークン (`--radius-*` / `--font-size-*`) は採らない**。
  「インラインでは表現できない」機能的な理由がある部分 (ホバー・フォーカス・モーダル外枠) は
  片付いており、残りはレイアウト値で、CSS へ移す利得が小さいわりに全画面の再検証が要る。
  **トークンだけ先に足すのも採らない** — `--space-*` は 6 個宣言して 7 回しか使われず
  (全部ユーティリティクラス内、`--space-xl` / `--space-2xl` は 0 回。2026-09-14 実測)
  使われないトークンが増えるだけ。
  `NestedModalShell` 化で減ったのは 55 箇所、`.viewer-status` 集約で 9 箇所と「自然に減る分」は小さい。
  共有クラス語彙の趣旨 (形 = コンポーネントの同一性) に当てはまる塊だけを処理する (上の 10)。
- **`ui-primary-action` / `ui-secondary-action` の `padding` 上書き約 50 箇所の一括吸収は採らない**。
  値は 23〜25 種に散っていて 3 段階が drift したのではなく最初から場当たり。sm/md/lg を当てるのは
  約 50 個のボタンを目視でしか検証できない変更。背景が状態を表す呼び出し側には
  `.ui-secondary-action` の `--action-bg` の継ぎ目がある ([[component-class-vocabulary]])。
- **`index.css` の自作ユーティリティ 23 クラス (計 95 回使用) の存廃は上の判断に従う**。
  先に消すと移行先が無いままインラインが増える。使用 0 の 6 クラスは削除済み。
- **z-index の局所値 (0〜130、`ExplorerToolbar` のドロップダウン 1000、`Sidebar` ユーザーメニュー
  1100、ドラッグゴースト 1200、モバイル詳細シート 2000) はトークン化しない**。同じ stacking
  context 内の前後関係でグローバルな層ではない。`#root` が `position: fixed` なのでアプリ全体が
  1 つの stacking context で、`document.body` へのポータル (ビューア / モーダル / `FileContextMenu`)
  は番号に関係なく常に上。ドロワー帯は `--z-floating-toolbar` 800 / `--z-drawer-backdrop` 900 /
  `--z-drawer` 950 (`--z-viewer` 1000 の下)。`.animate-fade` に `forwards` を戻さないこと —
  `to` の `translateY(0)` が残ると containing block になり fixed 子が箱に閉じ込められる
  ([[z-index-bands-and-containing-blocks]])。ESLint で数値 `zIndex` を一律禁止すると正当な用法まで巻き込む。
- **固定色のまま残すもの** (ユーザーコンテンツの上に乗るため、テーマに追従させてはいけない):
  `Dashboard/StorageTreemap.tsx` (彩度の高い矩形の上のラベル) / `Sidebar/SidebarPreview.tsx`
  (メディアサムネの上の再生アイコン) / `Photos/PhotoMap.tsx`・`MapAreaPicker.tsx` (地図タイルを
  filter で暗くした自己完結スキン) / `FileExplorer/utils/ocrRegions.ts` (スキャン画像の上の OCR
  領域配色) / `.file-grid-media-badge` / `.file-list-swipe-delete`。`--text-on-accent` と `--*-solid`
  は**両テーマで白文字が乗る前提**の値 (既存ユーザー = ダーク固定で使ってきた全員の見た目を
  変えずに light を足すため)。
- **実ブラウザでホバーを測るときは `CSS.forcePseudoState` を使わない** — `getComputedStyle` に
  反映されず、死んでいるホバーも生きているように見える。`Input.dispatchMouseEvent` で実際に
  ポインタを動かす。プローブは 1 つずつ表示 (`.modal-backdrop` がマウスを奪う)、隠す →
  `scrollIntoView` → 測るの順、実行ごとにランダムポート + 使い捨てプロファイル、テーマ切替後は
  500ms 待つ ([[video-player-gestures-and-cdp-harness]])。
- **フロントのコード分割は適切** — `React.lazy` / `lazy()` の呼び出しは **146 箇所**
  (2026-09-14 実測)。最大の `capstone.min` 5.1MB も遅延ロードされている。

## [-] ⏸ 33. ビューア 89 ファイルのダーク固定 (段階移行の途中)

> ⏸ 2026-09-13: ビューアごとの目視 (CDP) 確認を伴う段階移行で、1 ビューアずつ別タスクとして進める。

ビューア内の色リテラル約 1,450 箇所 (hex 928 + `rgb(a)` 519。2026-09-14 実測) はもともと全部ダーク前提。
`data-theme` は `:root` 限定にせず**任意の深さでマッチ**するので、
[`FullPreviewOverlay.tsx:1511`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1511)
と [`:1711`](../../apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx#L1711) の
コンテナに `data-theme="dark"` を付けるだけで部分木のトークンがダーク側に再解決され、light でも
破綻しない。写真 / 動画 / 3D / コードのキャンバスがダークなのは Google Photos や VS Code と同じ慣習。

- 手順: ビューアを 1 つトークン化 → そのビューアが `data-theme="dark"` の外に出せるか確認、を繰り返す。
  全ビューアが移行し終わった時点で `FullPreviewOverlay` の 2 箇所の属性を外す。
- **移行と同時にやる残件** (今切り離すともう一度触ることになる):
  - 正方形アイコンボタン残 18〜28 箇所 (数え方で変わる。寸法 18〜56px・角丸 4/6/8/50%/999px)。
    テーマ移行済みのクローム部分だけ `.ui-icon-button--framed` / `--round` に寄せてある
  - レンジスライダーの `outline: 'none'` — [`MMDPreview.tsx:550`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/MMDPreview.tsx#L550) /
    [`VerticalResetSlider.tsx:46`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/VerticalResetSlider.tsx#L46) /
    [`MidiDAWPlayer.tsx:1855`](../../apps/frontend-web/src/components/FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx#L1855)
    (`::-webkit-slider-thumb` まで書く必要がある)
  - ダーク固定由来の `#1e1e2e` 直書きが 31 箇所残り (着手前 55)
  - ホバー反応が無い `<button>` (全 412 個のうち大半がダーク固定ビューア内)
  - 上の 10 の 140 桁超の行 (長い行の 67% が `style={{`)

## [-] ⏸ 34. パレット: dark の `--accent-solid` が白文字で 4.19:1

> ⏸ 2026-09-13: 本文どおり「単独では動かさない」。パレット全体の見直し時に扱う。

dark の `--accent-solid` (#6366f1) は `--on-solid` の白文字で **4.19:1** (4.5 未満)。色を変えると
既存ユーザーのボタンの見た目が変わるため、**下げずに実測値を閾値として `contrast.test.ts` に
記録**してある (該当ペアの `min: 4`)。

- 方向: パレット全体の見直しとして扱う。単独では動かさない。

## [-] ⏸ 35. 実機で見ていないフロントの修正

> ⏸ 2026-09-13: 本番は authentik SSO の後ろでヘッドレスからログインできず、この環境からは実施不能。
> 実インスタンスで確認できる人の作業。

型・lint・テスト・`pnpm build` (LXD コンテナ内)・headless Chrome での部分検証までは通っているが、
実インスタンスで描画を見ていない。本番は authentik SSO の後ろにあり、ヘッドレスからログイン
できないため、コンポーネント単体を esbuild で iife バンドルして CDP で見る方式を採っている。

- [ ] 共有リンクでの 13 ビューアの実機動作 (psd / xcf / xbm / xpm / netpbm / dds / tga / torrent /
      url / x3d / sqlite / mmd / font)。特に **mmd は共有時にサブディレクトリのテクスチャを解決
      できない** (share の children 一覧は inode を返さず、ディレクトリに uuid も無いため再帰不可)。
      **共有フォルダ直下のテクスチャのみ解決する縮退動作**にしてある
- [ ] 共有リンクでの `.ipynb` (`useFileUrls()` 経由に修正済み)
- [ ] light テーマの実描画: サイドバー / ダッシュボード / 写真ビュー / AIChat。モーダル・ボタン・
      ステータス配色・外観セクション・トークン一覧は CDP で両テーマ確認済み
- [ ] z-index 修正 (commit `eb8d514`) のモバイル幅での確認: 写真ビューで選択ツールバーを出した
      状態でドロワーを開き、ツールバーがスクリムの下に沈むこと / エクスプローラのモバイル詳細
      シートが画面全体を覆うこと / ドラッグゴーストが指の位置に出ること。合成ページでの
      `document.elementFromPoint` 確認までは済み、実インスタンスは未確認
- [ ] react-hooks 修正 (commit `06de005`、37 ファイル) のブラウザでの実行時確認。
      lint / tsc / vitest と 2 視点の反証レビューまでで、実際に開いて動かしてはいない。
      特に `PrivateAppShell` の photos タブ無効時の URL 修復 (戻るボタンで `/photos` に来る経路)

---

## リポジトリ

## [-] ⏸ 11. `.git` が 410MB のまま (履歴の書き換えが未実施)

> ⏸ 2026-09-13: 破壊的操作で全 clone の再取得が要るため**ユーザーの実行判断待ち**。手順は
> [`scripts/git-history-prune.sh`](../../scripts/git-history-prune.sh) に固めた (`analyze` は読み取り専用、`execute <dir>` は
> 新規 clone 上で `git filter-repo` を走らせ push はしない)。`analyze` の実測: emulatorjs 294.6MB / ruffle 27.7MB /
> viwer/dist 8.8MB / EXIF.gif 22.1MB、履歴の blob 合計 519MB のうち 353MB が落ちる。

emulatorjs (295MB / 227 ファイル) と ruffle (28MB / 5 ファイル) を
[`scripts/web-assets-dist.sh`](../../scripts/web-assets-dist.sh) の GitHub Releases 配布へ移し、
`viwer/dist/` の生成 HTML 9.2MB と `EXIF.gif` 17MB も処理した結果、
**追跡サイズは 441.5MB → 94.6MB** になった (2026-09-14 実測: `git ls-tree -r -l HEAD`)。
ただし `.git` 自体は **410MB**で、これらは履歴に残っている。新規クローンは今もその全量を引く。

- 影響: 実害はクローン時間とディスクのみ。動作には影響しない
- 方向: `git filter-repo` で `apps/frontend-web/public/emulatorjs/`、
  `apps/frontend-web/public/libs/ruffle/`、`viwer/dist/`、`docs/assets/EXIF.gif` の
  旧 blob を落とす。**全 clone の再取得が必要**になる破壊的操作なので、
  他マシン (192.168.5.4 の Pascal 機など) での作業が無いタイミングを選ぶこと
- 前提: 配布物の往復は検証済み (実ディレクトリを退避 → `ensure` で再取得 →
  `diff -rq` が `.dist-release` マーカー以外完全一致)。リリースタグは `web-assets-20260912`

---

## 実機確認が残っている修正

09-06 で修正したが動作を実機で見ていないもの。コードの問題ではなく**確認作業**。

- [ ] **5-8** WOPI ハンドラの共有 (`share_`) 経路 — パスワード付き共有を Collabora で開く / 長時間編集の保存
- [ ] **7-1** X3D プレビューの iframe sandbox 化 — 外部テクスチャ付き X3D で表示確認
- [ ] **8-4** systemd ハードニング — 次回 `async-setup.sh` 実行後にサービス起動を確認
      (**8-5 の Caddy セキュリティヘッダは 2026-09-13 に dev で確認済み**: `X-Content-Type-Options` /
      `Referrer-Policy` / `X-Frame-Options` / `Permissions-Policy` が応答に乗っている)
- [ ] **5-5** セッション Cookie の期限・世代 — デプロイ直後の全員再ログインを確認
- [ ] **ミラー同期** — 2 プール 1 グループの構成で FUSE 越しに `cp` し、両プールに同じ実体が
      できること / 片方を消しても読めること。ユニットテスト (`rebuild_worker`) は実ファイルで
      同期関数を確認済みだが、実マウントでのイベント発火は見ていない
- 運用メモ: 新しい秘密 `FS_SHARE_COOKIE_SECRET` は次回セットアップで自動生成される。
  それまでは共有 / 公開ページのパスワード Cookie がバックエンド再起動で失効する (WARN ログで通知)。

---

## 仕様として確定した制限 (問題としては扱わない)

- `RENAME_EXCHANGE` / `RENAME_WHITEOUT` は `EINVAL`。
- `setlk(F_OFD_SETLKW)` はヘルパースレッドで待つ。待機中に呼び出し側が死んでも、ロックが
  空くまでスレッドは残る (取得後すぐ解放される)。
- FUSE 監査キュー (65536 件) が溢れた分はドロップして計数・警告する。
- FUSE 書き込み中のサイズは 1 秒間隔でしか inode 行に反映されない (getattr / lookup /
  flush / fsync / release では強制反映)。Web の一覧表示だけ最大 1 秒遅れる。
- ディレクトリ移動・同名移動では RAG を再インデックスしない (`rag_repath` で名前とパスだけ直す)。

### VFS の回帰確認 (dev、修正前は 100% 失敗 / 22 回目で EIO だったもの)

```bash
cd /mnt/rag && rm -rf _t && mkdir _t && cd _t && git init -q repo \
  && (cd repo && touch a && git add . && git -c user.email=t@t -c user.name=t commit -qm i) \
  && git clone -q /mnt/rag/_t/repo c1 && echo "clone OK"
python3 - <<'PY'
import os, time
lat = []; eio = 0
for i in range(300):
    p = f"f{i}"; open(p, "wb").write(b"x")
    t = time.perf_counter()
    try: os.unlink(p)
    except OSError: eio += 1; continue
    lat.append((time.perf_counter() - t) * 1000)
lat.sort(); print(f"eio={eio} p99={lat[int(len(lat)*0.99)-1]:.2f}ms")
PY
cd / && rm -rf /mnt/rag/_t
```

---

## 問題ではないと判断したもの

読んで確認したうえで、指摘しないもの。

- **i18n の `t('key', '日本語')` 形式 181 箇所** — 全キーが `translation.json` に存在し、
  `translationKeys.test.ts` が守っている。インラインのデフォルトは到達しない。
- **ai-worker のブロッキング処理** — `asyncio.to_thread` で正しくオフロードされている。
- **`stores/db.rs` の writer 設計** — `BEGIN IMMEDIATE` 統一と `WRITER_BUSY_TIMEOUT` (500ms) の
  根拠がコメントで明示されていて、判断が追える。読み取り接続の共有は 2026-09-13 に
  `Database::reader()` の接続プールへ移して解消済み。
- **スキーマ設計そのもの** — `dir_entries` 単一正・`inode_paths` / `inode_visibility` の
  マテリアライズは筋がよい。旧 W-11 (FK 索引の欠落) は漏れであって設計の問題ではなかった。
- **`public/emulatorjs` 296MB など** — git 管理外で GitHub Releases 配布
  (`scripts/web-assets-dist.sh`)。意図どおり。

## 過去の監査から落とした項目

`audit-remaining-2026-09-10.md` の未対応項目のうち、2026-09-12 にコードを確認して
**既に解消していた**もの。参照されても困らないよう理由ごと残す。

| 元番号 | 09-10 の記述 | 実態 |
| --- | --- | --- |
| B-9 | ai-worker の `GET /api/ai/status` だけトークン不要 | `require_internal_token` を呼ぶようになった ([main.py:406](../../apps/ai-worker/main.py#L406))。`/api/ai/device-status` も同じハンドラで保護されている |
| 7-2 | TSX ライブプレビューが esm.sh から React を読み込む | `vite.config.ts` の `tsxPreviewRuntimePlugin` が `react` / `react-dom` / `lucide-react` を自ホストの `/libs/tsx-preview` へバンドルする。`esm.sh` の参照は 0 件 |
| 3-9 | フロントエンドの自動テストが 0 件 | vitest が **24 ファイル** (`src/**` 23 + `preview-runtime/**` 1) |
| 3-12 | API クライアント層がない | `src/lib/api/` (client / paths / errors) が整備済み。生 `fetch` は `client.ts` 内の 1 箇所のみで、ESLint の `error` ルールが新規混入を止めている |
| 3-6 | 巨大ファイル (`rag_index_worker.rs` 6,321 行 / `photo_store.rs` 5,824 行 / `photos.rs` 5,347 行) | いずれも分割済み。最大は `api/shares.rs` 3,986 行 |
| 4-1 | 約 362MB のバイナリ資産が git 追跡下 | 追跡サイズ **441.5MB → 94.6MB**。履歴に残っている分は上の 11 |

---

## 着手順の提案

効果 / 労力比で並べると:

1. **[W-1] `inline_pattern` を open 時に解決** — `OpenFile` に 1 フィールド追加。read の DB 往復が消える。
2. **[W-6] URL UUID の払い出しを読み取り経路から外す** — 読み書き競合が 1 つ減る。
   FUSE `mkdir` だけが振っていないので、`mkdir` 側の払い出し + 既存ぶんの補填マイグレーションをセットで。
   これを先にやると 4 の計測 (`database.writer_wait`) がきれいになる。
3. **[W-3] + [W-5] 写真系を SQL に寄せる** — `/photos/summary` の `COUNT(*)` 化だけでも効果が大きく、
   `GET /photos/assets` を隣の `search_photos` と同じ refill ループに揃えるのは同じ場所の作業。
4. **[W-12] ディスク使用量 API** — 深さ上限 + single-flight。現状クライアントは必ずタイムアウトする。
5. **[W-2] 再帰サイズの扱いを決める** — 設計判断が要るので、方針 (遅延 API / 集計テーブル) を先に決める。
6. **[W-4] gdrive の async 化** — 影響範囲が広い。gdrive バックエンドを実運用する予定の有無で優先度が変わる。

CI は既にあるので ([ci.yml](../../.github/workflows/ci.yml))、上の作業はそのまま
`cargo test` / `pnpm test` / registry 検査に載る。

---

## 統合時に直した記述

2026-09-14 の統合で、2 文書の食い違い・コードとのずれを突き合わせて直したもの。
「なぜその数字だったか」を追えるように残す。

### 2 文書が矛盾していたもの

| 事項 | 旧 `remaining.md` | 旧 `whole-repo-audit` | 実測 (2026-09-14) |
| --- | --- | --- | --- |
| 項目番号 | 4 / 5 / 8 / 12 / 17 を使用 | 同じ 4 / 5 / 8 / 12 / 17 を**別の内容**で使用 | `W-` 接頭辞で分離 (上の「番号の規約」) |
| フロントのテスト | 到達点「24 files / 375 tests」、落とした項目の表「22 ファイル / 310 ケース」 | 規模表「23 ファイル・328 ケース」 | **24 ファイル** (`src/**` 23 + `preview-runtime/**` 1) |
| `std::env::var` の箇所数 | 26 の見出し「164 箇所」 | W-21「167 箇所」 | **172 箇所** |
| writer の競合相手 | 4 は*書き込み*ハンドラ前提 | W-6 が「読み取りハンドラも writer を取る」と指摘 | W-6 が正しい。両項目を隣接させ相互参照を入れた |
| `style={{` の箇所数 | 10 は「3,585」、到達点は「3,586」(同一文書内で不一致) | — | **3,596** |

### コードと合っていなかったもの

| 項目 | 旧記述 | 実測 (2026-09-14) |
| --- | --- | --- |
| W-6 | 「ディレクトリに URL UUID を振る経路はここ以外に存在しない。`api::create_directory` も WebDAV `MKCOL` も振らない」 | **誤り**。API / WebDAV は `ObjectStorageBackend::create_directory` で振る。振らないのは **FUSE `mkdir` だけ**。項目の適用範囲を書き直した |
| W-15 | 「`AuthUid` / `VisibleInode` は現在 20 箇所で使用」 | `VisibleInode` **5 箇所**、`AuthUid` **0 箇所**。「型はあるがまだ普及していない」に書き直した |
| W-15 | 「12 箇所の呼び出し」 | `make_fake_user_headers` の呼び出しは **11 箇所** |
| W-3 | 「`asset_visible()` が `get_inode()` と `asset_index_visible_for_user()` を引く」 | `asset_visible()` は `get_inode()` + `check_visible()`。`asset_index_visible_for_user()` を呼ぶのは別関数の `asset_visible_in_photo_index()` |
| W-7 | 手書き `match` 75 腕 | **71 腕** (`files.rs:664-745`) |
| W-8 | i18n 1,864 キー | **1,878 キー** (en/ja 差分 0) |
| W-21 | `unwrap()` 693 / `expect()` 84 / `eprintln!`+`println!` 14 | **709 / 92 / 10** |
| W-21 | 「React.lazy 92 箇所」(問題ではないと判断した節) | `React.lazy(` 80 + 素の `lazy(` 66 = **146 箇所** |
| 規模表 | Rust 81,045 行 / Python 2,728 行 / 設定 249 項目 | **81,348 行 / 3,720 行 (テスト込み) / 250 項目** |
| 10 | 140 桁超 1,337 行、`style={{` 率 60〜84% | **1,439 行**、うち `style={{` を含むもの 966 = **67%** |
| 11 | `.git` 404MB / 追跡 94.3MB | **410MB / 94.6MB** |
| 26 の索引 | 「バックエンド構造 23〜26 (残 25・26)」だが本文に 25 が無い | 25 は `35f36b3` で解決済み。索引を作り直した |
| 28 | `FullPreviewOverlay.tsx` useState 21 | **20** |
| 33 | `#1e1e2e` 28 箇所 / スライダー 3 箇所の行番号 | **31 箇所** / 行番号は全て更新 (`MMDPreview:527→550`, `VerticalResetSlider:27→46`, `MidiDAWPlayer:1827→1855`) |
| 到達点 | `pnpm lint` 0 error / 260 warning | **0 error / 257 warning** (全て `no-explicit-any`) |
| 5 / 8 ほか | 各所の行番号リンク | `persist_media_transcription` 853→847、`get_transcription_by_uuid` 261→252、`unit_embedding_text` 27→36、`rag_search.rs` 0.18 が 1082→1103 など更新 |

### 変わっていなかったことを確認したもの

`clippy --all-targets` **152 警告** (内訳 `too_many_arguments` 39 / `taken reference` 12 /
`collapsible_if` 6、`regex in a loop` 0) ・ `lock().unwrap()` **0** ・ `tracing` マクロ **248** ・
`swr` の import **1 箇所** / `useEffect` **360 箇所** ・ `list_assets_for_index_catalog` の
呼び出し **8 箇所** ・ inode の LRU キャッシュ **不在** ・ FUSE TTL **1 秒** ・
ディスク使用量の TTL 60s / ポーリング 60s / タイムアウト 5s ・ `PROBE_TIMEOUT` 2 秒・
`/system/services` のキャッシュ **無し** ・ `IDLE_POLL_SECONDS = 2` ・
`eslint.any-baseline.json` **55 ファイル** ・ `--space-*` 宣言 6 / 使用 7 ・
Rust テスト **256 関数** ・ フロント TS/TSX **94,567 行** ・ Rust **141 ファイル** ・
`reqwest::blocking` は gdrive の **1 ファイルのみ** ・ 退行を止めている機構の **全ファイル実在**。
