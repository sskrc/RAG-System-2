# リポジトリ全体監査 (2026-09-12) — 白紙の目で見た違和感

既存の設計方針・メモ・`docs/problem/*.md` の結論を **いったん無効として** リポジトリ全体を
読み直し、「普通に考えておかしい実装」「非効率な実装」を洗い出したもの。

対象と規模:

| | |
| --- | --- |
| `apps/backend-rs` | Rust 141 ファイル / 81,045 行 |
| `apps/frontend-web` | TS/TSX 94,567 行、ビルド後 341 チャンク |
| `apps/ai-worker` | Python 2,728 行 |
| `async-setup.sh` | 3,805 行 / 137 関数 / 設定 249 項目 |
| テスト | Rust 250 関数 / フロント 23 ファイル・328 ケース / CI あり ([ci.yml](.github/workflows/ci.yml)) |

本書は**新規に見つかったもの**を中心に書く。既存ドキュメントと重なる項目は「既出」と明記し、
末尾の 「既存ドキュメントとの突き合わせ結果」 に、統合元の文書との関係をまとめた。

**運用** (2026-09-14): 解決した項目はこの文書から削除する。**番号は振り直さない** —
コミットメッセージからの参照を壊さないため、[remaining.md](remaining.md) と同じ規約。
削除済み: **10** 設定レジストリの乖離 (`9071f21`)、**13** CI がない (`40c07d1`)、
**14** `rebuild_worker` が死んでいる (`77ace8b`)。
残った項目の数値・行番号は 2026-09-14 にコードと突き合わせて更新した。

---

## 重大度サマリ

| # | 項目 | 層 | 影響 |
| --- | --- | --- | --- |
| 1 | FUSE `read()` がチャンクごとに SQLite 3 クエリ | VFS | 1GB 読み出しで約 24,000 クエリ |
| 2 | ディレクトリ一覧がサブディレクトリ数だけ再帰集計 | API | 一覧 1 回で部分木全走査 × N |
| 3 | 写真系 8 箇所が全件ロード + N+1 + Rust 側集計 | API | `/photos/summary` が数十万クエリ |
| 4 | gdrive バックエンドがブロッキング HTTP | Storage | tokio ワーカーを最大 120 秒占有 |
| 5 | `GET /photos/assets` だけ LIMIT 後に可視性フィルタ | API | 1 ページが 120 件未満になり終端を誤判定 |
| 6 | GET ハンドラが書き込みロックを取る | API | 読み取りが FUSE 書き込みと競合 |
| 7 | MIME 判定が 2 実装 → 経路で Content-Type が変わる | API | プレビュー可否が経路依存 |
| 8 | AI チャットのプロンプトが日本語固定 | AI | 言語設定が効かない |
| 9 | トレースログが既定 ON・相対パス・無回転 | AI | 無制限にファイルが育つ |
| 11 | FK 子カラムの索引欠落 | DB | 削除でフルスキャン |
| 12 | ディスク使用量 API が木全体を JSON 化 | API/UI | 大規模ツリーで常に失敗 |
| その他 | 15〜21 | — | 中〜小 |

---

## 1. FUSE の `read()` が、チャンクごとに SQLite を 3 回引く

**場所** [apps/backend-rs/src/vfs/file.rs:377](apps/backend-rs/src/vfs/file.rs#L377) /
[src/stores/metadata_store_sqlite.rs:204-313](apps/backend-rs/src/stores/metadata_store_sqlite.rs#L204-L313)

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
(監査時に併記していた「読み取り接続が `Mutex` 1 本で直列化され、その間ほかの API リクエストの
読み取りも止まる」は 2026-09-13 に解消済み — [db.rs:327](apps/backend-rs/src/stores/db.rs#L327) の
`Database::reader()` が接続プールになった。クエリ本数そのものは変わっていない。)

`inline_pattern` が付くのは [file.rs:251](apps/backend-rs/src/vfs/file.rs#L251) の
「作ったばかりで一度も書かれていない空ファイル」だけ。つまり **実データを持つファイルの読み出しは、
100% 空振りする判定のために全チャンクで DB を引いている**。

- 方向: `open()` の時点で `inline_pattern` を解決し、`OpenFile`(既に `ino` / `audited` /
  `pending_size` / `writable` を持つ) に載せる。read 側は `open_files` の参照だけで済む。
- 併せて: FUSE の属性 TTL が [src/util.rs:5](apps/backend-rs/src/util.rs#L5) で **1 秒**固定。
  カーネルキャッシュがほぼ効かないので `getattr` / `lookup` も同じ 3 クエリを繰り返す。
  外部書き込みがない構成では 5〜30 秒に上げるだけでメタデータ問い合わせが桁で減る。
- inode キャッシュ(LRU)は**どこにも存在しない**(`grep -rn 'lru\|moka\|inode_cache'` が 0 件)。

## 2. ディレクトリ一覧が、サブディレクトリごとに全部分木を再帰集計する

**場所** [src/api/files.rs:82-92](apps/backend-rs/src/api/files.rs#L82-L92) →
[src/stores/metadata_store_sqlite.rs:1142](apps/backend-rs/src/stores/metadata_store_sqlite.rs#L1142)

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

同じ計算を `metadata_response`(単体 GET) も通る。

- 方向: ディレクトリの再帰サイズは (a) 一覧では返さず遅延取得の別 API にする、
  (b) `inode_sizes` のような集計テーブルを `dir_entries` の更新と同じトランザクションで維持する、
  (c) 最低でも ino ごとの TTL 付きキャッシュを置く、のいずれか。
  `inode_visibility` / `inode_paths` で既にマテリアライズ方式を採っているので、(b) が既存設計と整合する。

## 3. 写真系 8 箇所が「全件ロード + Rust 側 N+1 + Rust 側集計」

**場所** `list_assets_for_index_catalog` の呼び出し 8 箇所 —
[photos/assets.rs:474](apps/backend-rs/src/api/photos/assets.rs#L474) /
[:513](apps/backend-rs/src/api/photos/assets.rs#L513) /
[photos/places.rs:44](apps/backend-rs/src/api/photos/places.rs#L44) /
[:121](apps/backend-rs/src/api/photos/places.rs#L121) /
[photos/settings.rs:137](apps/backend-rs/src/api/photos/settings.rs#L137) /
[shares.rs:2253](apps/backend-rs/src/api/shares.rs#L2253) / [:2437](apps/backend-rs/src/api/shares.rs#L2437) /
[:2463](apps/backend-rs/src/api/shares.rs#L2463)

`list_assets_for_index_catalog` は **LIMIT なし**で `photo_asset_view` を全件 SELECT する
([photo_store/assets.rs:626](apps/backend-rs/src/stores/photo_store/assets.rs#L626))。
このビューは 1 行ごとに相関サブクエリを 2 本(`inode_paths` / `dir_entries`)持つ
([0001_init.sql](apps/backend-rs/src/stores/migrations/0001_init.sql))。
そのうえ呼び出し側は 1 行ごとに `asset_visible()`
([photos/visibility.rs:7](apps/backend-rs/src/api/photos/visibility.rs#L7)) を回し、
これがさらに `get_inode()`(=3 クエリ) と `asset_index_visible_for_user()` を引く。

最悪の例が **`GET /photos/summary`** ([assets.rs:506-523](apps/backend-rs/src/api/photos/assets.rs#L506-L523))。
返り値は `{"asset_count": N}` の整数 1 個だけなのに、

- 全アセット行を 36 カラム分マテリアライズ (5 万枚なら `String` 数十万個)
- ビューの相関サブクエリ 10 万回
- 可視性のために `get_inode` 5 万回 = SQL 15 万本

を毎回やる。`PhotoExplorer` はマウントのたびにこれを呼ぶ
([PhotoExplorer.tsx:252](apps/frontend-web/src/components/Photos/PhotoExplorer.tsx#L252))。

カメラ一覧([places.rs:44-](apps/backend-rs/src/api/photos/places.rs#L44))・撮影地一覧・ディレクトリ
ツリー([assets.rs:474-](apps/backend-rs/src/api/photos/assets.rs#L474))も同じ形で、
**SQL の `GROUP BY` 1 本で済む集計を Rust の `BTreeMap` でやり直している**。
`idx_media_metadata_camera` という索引まで用意されているのに使われていない。

- 方向: 件数は `SELECT COUNT(*)`、カメラ/撮影地は `GROUP BY` に寄せる。
  可視性は Rust の後段フィルタではなく、`inode_visibility` を JOIN した SQL 述語にする
  (既に `is_visible_via_descendants` が同テーブルを引いており、JOIN 可能な形になっている)。

## 4. Google Drive バックエンドがブロッキング HTTP を async ハンドラから叩く

**場所** [src/storage/google_drive_backend.rs:6](apps/backend-rs/src/storage/google_drive_backend.rs#L6)
(`use reqwest::blocking::Client;`) / [:717-724](apps/backend-rs/src/storage/google_drive_backend.rs#L717-L724)

`MetadataStore` トレイトは全同期。`GoogleDriveBackend` はそれを実装し、
[main.rs:478](apps/backend-rs/src/main.rs#L478) で `RoutingMetadataStore` の backend list に入る
= **`state.metadata` の一部になる**。

一方 API の 291 個の `async fn` ハンドラはストアを同期呼び出ししている
(`state.metadata.` / `state.photo_store.` の呼び出しは 246 箇所、うち `spawn_blocking` は 13)。
つまり gdrive 配下の inode に対する `lookup` / `readdir` / `get_inode` は、
**tokio のワーカースレッド上で同期の Google Drive API 往復をそのまま待つ**。

タイムアウトは `connect_timeout` 10 秒 / `timeout` **120 秒**。
`tokio::runtime::Runtime::new()`([main.rs:642](apps/backend-rs/src/main.rs#L642)) は
ワーカー数 = CPU コア数なので、4 コア機なら **Drive が詰まった 4 リクエストでランタイム全停止**する。

- 方向: `reqwest` の `blocking` feature を落とし、gdrive クライアントを async にして
  バックエンド境界を `async_trait` にする。移行が重いなら、少なくとも gdrive に触れうる
  ハンドラを `spawn_blocking` に包み、`timeout` を 120 秒から現実的な値に下げる。
- 参考: `blocking` feature を必要としているのはこの 1 ファイルだけ。

## 5. `GET /photos/assets` だけ、LIMIT/OFFSET の後に Rust で可視性フィルタしている

**場所** [src/api/photos/assets.rs:96-107](apps/backend-rs/src/api/photos/assets.rs#L96-L107)
(`list_assets`)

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
- レスポンス型 `PhotoAssetListResponse` に `has_more` / `next_offset` がそもそも無い。

**補足 (2026-09-14 の再確認)**: 監査の初版は「写真系の一般的な欠陥」と書いていたが、これは誤り。
**隣の 2 ハンドラは既に対策済み**で、残っているのはこの 1 経路だけだった:

- `search_photos` ([assets.rs:232-277](apps/backend-rs/src/api/photos/assets.rs#L232-L277))
- `get_album` ([albums.rs:88-136](apps/backend-rs/src/api/photos/albums.rs#L88-L136))

どちらも `MAX_SCAN_ROWS = 10_000` を上限に DB ページを読み足し、`has_more` を
「フィルタ後の件数」ではなく「DB が LIMIT いっぱい返したか」で決め、消費した DB オフセットを
`next_offset` として返している。初版が挙げていた `albums.rs:316` はページングではなく
`album_response` (カバー画像の可視性フィルタ) で、誤引用だった。

- 方向: `list_assets` を上の 2 つと同じ refill ループに揃える。ロジックは既にあるので、
  3 箇所の共通ヘルパに括り出すのが素直。
  本筋は可視性を SQL 述語(`inode_visibility` の JOIN)に入れて LIMIT の前に効かせることだが、
  それは 3 と同じ作業になる。

## 6. GET ハンドラがグローバル書き込みミューテックスを取る

**場所** [src/api/files.rs:57-83](apps/backend-rs/src/api/files.rs#L57-L83)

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
([stores/db.rs:139](apps/backend-rs/src/stores/db.rs#L139))。

払い出しは「まだ `file_uuid` を持たないディレクトリ」に限られるので、同じディレクトリで
何度も起きるわけではない。ただし

- **ディレクトリに URL UUID を振る経路はここ以外に存在しない。** `Uuid::new_v4` の全参照を見ても、
  FUSE の `mkdir` も [`api::create_directory`](apps/backend-rs/src/api/files.rs#L2026) も
  WebDAV の `MKCOL` も `file_uuid` を設定しない。つまりこれは例外ケースではなく**既定動作**で、
  **Web UI から初めて開いた一覧表示で、サブディレクトリの数だけ書き込みトランザクションが連続する**
- その間、マウント全体のメタデータ書き込みが writer ミューテックス待ちになる
- 「読み取り API が書き込む」ので、読み取り専用として扱えない(レプリカ・read-only 運用ができない)

`docs/problem/remaining.md` の「4. 共有 writer の待ちを踏まえた書き込みハンドラの整理」は
*書き込みハンドラ*を想定しているが、実際には**読み取りハンドラも writer を取っている**。
2026-09-13 に入った `database.writer_wait` ヒストグラムには、この払い出しぶんも混ざる。

- 方向: URL 用 UUID の払い出しはディレクトリ作成時(`mkdir` / FsEvent)に済ませ、
  読み取り経路からは外す。既存データの補填は 1 回のマイグレーションか起動時バッチで。

## 7. MIME 判定が 2 実装あり、経路で Content-Type が変わる

**場所** [src/api/files.rs:657-739](apps/backend-rs/src/api/files.rs#L657-L739)(手書き `match` 75 腕)
vs `mime_guess` を使う 9 箇所
([webdav.rs:1161](apps/backend-rs/src/api/webdav.rs#L1161),
[:1254](apps/backend-rs/src/api/webdav.rs#L1254),
[shares.rs:750](apps/backend-rs/src/api/shares.rs#L750),
[:3109](apps/backend-rs/src/api/shares.rs#L3109),
[pages.rs:344](apps/backend-rs/src/api/pages.rs#L344),
[:427](apps/backend-rs/src/api/pages.rs#L427),
[files.rs:3014](apps/backend-rs/src/api/files.rs#L3014),
[ai_chat/fs_helpers.rs:946](apps/backend-rs/src/ai_chat/fs_helpers.rs#L946),
[media_metadata.rs:936](apps/backend-rs/src/stores/media_metadata.rs#L936))

`mime_guess` は依存に入っているのに、**メインのファイル配信 `/api/fs/files/{uuid}` だけが
手書きテーブルを使う**。したがって同じファイルでも

- Web UI 経由 → 手書きテーブルの判定
- WebDAV / 共有リンク / 公開ページ経由 → `mime_guess` の判定

で `Content-Type` が変わる。手書き側にない拡張子は `application/octet-stream` になるため、
「Web UI ではプレビューできないが共有リンクでは開ける(逆も)」という再現しにくい差が出る。

- 方向: `mime_guess` に一本化し、手書きテーブルは `mime_guess` が外す既知の例外
  (`.pmx` → `application/x-mmd-model` のような独自型)だけを上書きする薄い層に縮める。

## 8. AI チャットのプロンプトが日本語固定で、i18n を無視している

**場所** [src/ai_chat/prompt.rs:227-249](apps/backend-rs/src/ai_chat/prompt.rs#L227-L249) /
[:382](apps/backend-rs/src/ai_chat/prompt.rs#L382) /
[:154-156](apps/backend-rs/src/ai_chat/prompt.rs#L154-L156)、
フロント側 [AIChat.tsx:667-708](apps/frontend-web/src/components/AIChat/AIChat.tsx#L667-L708) /
[:1035-1038](apps/frontend-web/src/components/AIChat/AIChat.tsx#L1035-L1038)

```rust
"あなたは社内向けのRAG/メディア操作アシスタントです。... 自然な日本語で簡潔に答えてください。"
```

アプリには ja/en の完全な i18n(両ロケール 1,864 キーで差分 0)と `FS_DEFAULT_LANGUAGE` 設定、
ユーザー単位の言語切り替えがあるのに、**AI チャットだけがそれを一切参照していない**。
英語 UI のユーザーが英語で質問しても日本語で返ってくる。

フロント側も承認フローの再開プロンプトを日本語リテラルで組み立てているので、
バックエンドを直しても片方が残る。

- 方向: 言語をリクエストコンテキスト(セッション or `Accept-Language`)から渡し、
  プロンプトの言語指示部分だけ差し替える。フロントの `buildOperationResumeRequestText` 等も
  `t()` 経由にする。
- 併せて: 真に未翻訳のリテラルは 9 ファイル 30 行。
  実害があるのは [PublishSection.tsx:244](apps/frontend-web/src/components/FileExplorer/Sidebar/PublishSection.tsx#L244) /
  [:324](apps/frontend-web/src/components/FileExplorer/Sidebar/PublishSection.tsx#L324) の `'公開'` ボタンと、
  [FileDetailsSidebar.tsx:780](apps/frontend-web/src/components/FileExplorer/FileDetailsSidebar.tsx#L780) の
  `window.alert('削除に失敗しました: ...')`。
  なお `t('key', '日本語デフォルト')` 形式の 181 箇所は**全キーが translation.json に存在する**ので無害
  (`translationKeys.test.ts` が守っている)。

## 9. `ai_chat_trace.log` が既定 ON・相対パス・1 行ごとに open・無回転

**場所** [src/ai_chat/trace.rs:45-59](apps/backend-rs/src/ai_chat/trace.rs#L45-L59) /
[:134](apps/backend-rs/src/ai_chat/trace.rs#L134) / [:149-156](apps/backend-rs/src/ai_chat/trace.rs#L149-L156)

```rust
fn trace_enabled() -> bool { env_flag_enabled("AI_CHAT_TRACE_ENABLED", true) }   // 既定 true
fn trace_log_path() -> PathBuf { ... .unwrap_or_else(|| PathBuf::from("ai_chat_trace.log")) }  // 相対
```

4 つ重なっている。

1. **既定が ON。** `settings_table` の既定も `true`。
2. **既定パスが相対**なので、プロセスの CWD にできる。実際 `apps/backend-rs/ai_chat_trace.log`
   が 870KB で放置されている(`.gitignore` の `*.log` に救われているだけ)。
3. **イベント 1 行ごとに `OpenOptions::new().create(true).append(true).open()`。**
   ファイルハンドルを保持しないので、トレース 1 行 = open + write + close のシステムコール 3 回。
4. **ローテーションもサイズ上限もない。** 無制限に育つ。

- 方向: 既定を OFF にする。有効時は絶対パス必須にし、ハンドルを `OnceLock<Mutex<File>>` で保持、
  サイズ上限 + 世代ローテーションを入れる。`tracing-subscriber` を既に依存に持っているので、
  専用のレイヤーとして実装すれば 2〜4 が一度に解決する。

## 11. FK の子カラムに索引がなく、削除時にフルスキャンする

**場所** [src/stores/migrations/0001_init.sql](apps/backend-rs/src/stores/migrations/0001_init.sql)

`PRAGMA foreign_keys = ON` なので、親行を消すたびに SQLite は子テーブルを
「子カラム = 親キー」で検索する。索引がなければ**毎回フルスキャン**になる。
索引が無い FK 子カラム:

| テーブル.カラム | 親 | 動作 | 規模 |
| --- | --- | --- | --- |
| `photo_asset_faces.cluster_id` | `photo_face_clusters` | SET NULL | 顔は写真数 × 人数。最大級 |
| `photo_asset_faces.manual_cluster_id` | 同上 | SET NULL | 同上 |
| `photo_face_corrections.face_id` | `photo_asset_faces` | CASCADE | 顔削除のたび |
| `photo_similarity_items.asset_id` | `photo_assets` | CASCADE | PK は `(group_id, asset_id)` なので単独検索不可 |
| `photo_albums.cover_asset_id` | `photo_assets` | SET NULL | 小 |
| `photo_people.primary_cluster_id` | `photo_face_clusters` | SET NULL | 小 |

`photo_asset_faces` には `idx_photo_asset_faces_effective_cluster ON (COALESCE(manual_cluster_id, cluster_id))`
という式索引はあるが、**FK の整合性チェックはこの式索引を使えない**(単独カラムの索引が要る)。
クラスタのマージ/削除は人物管理の主要操作なので、顔が数十万行あると 1 クラスタ削除で 2 回フルスキャンする。

対照的に `photo_album_items` には `idx_photo_album_items_asset` がちゃんとある。抜けは意図ではなく漏れに見える。

- 方向: 上記 6 カラムに単純索引を追加。**ただし `0001_init.sql` の直接書き換えはもう使えない** —
  [stores/db.rs:24-33](apps/backend-rs/src/stores/db.rs#L24-L33) のとおり、新スキーマを適用済みの
  DB が既に存在するため 0001 の書き換えは二度と走らない。`0002_rag_index_state.sql` に続く
  `0003_*.sql` を足して `MIGRATIONS` に 1 行追加する形になる (監査の初版は旧運用のまま書いていた)。

## 12. ディスク使用量 API が木全体を JSON にして返す

**場所** [src/api/system.rs:601-672](apps/backend-rs/src/api/system.rs#L601-L672) /
[Dashboard.tsx:553](apps/frontend-web/src/components/Dashboard/Dashboard.tsx#L553)

`calculate_usage_recursive` は VFS ルートから**全ファイルを 1 個ずつ `serde_json::Value` にして
木構造ごと返す**。深さ制限も件数制限もない。100 万ファイルなら 100 万ノードの JSON。

さらに時定数が噛み合っていない。

| | 値 |
| --- | --- |
| サーバー側キャッシュ TTL | 60 秒 |
| Dashboard の再取得間隔 (`fetchHeavyStats`) | 60 秒 |
| クライアント側タイムアウト | **5 秒** |

- ポーリング間隔 = TTL なので、**毎回キャッシュが切れた直後に取りに行く**設計になっている。
- 大きなツリーでは walk が 5 秒で終わらず、クライアントは必ずタイムアウトする。
  `spawn_blocking` はキャンセルされないのでサーバーは walk を続け、CPU だけ食う。
- single-flight がないので、ダッシュボードを複数タブ開くとその数だけ並行して全走査する。

- 方向: 深さ上限(例: 3)と「上位 N + others」への集約をサーバー側でやる(フロントの
  `StorageTreemap` は既に `others` ノードを扱える)。TTL をポーリング間隔より十分長くし、
  同一 uid の計算中フラグで single-flight にする。クライアント側タイムアウトも実態に合わせる。

## 15. 認証なし公開経路が、所有者になりすまして内部ハンドラを呼ぶ

**場所** [src/api/shares.rs:1257](apps/backend-rs/src/api/shares.rs#L1257) と、その 12 箇所の呼び出し

```rust
fn make_fake_user_headers(headers, uid) -> HeaderMap {
    fake_headers.insert("X-User-ID", uid);   // = share.created_by
    ...
}
```

共有リンク(無認証)のハンドラが、**共有作成者の uid を詐称したヘッダを合成して**内部ハンドラを呼ぶ。
権限の境界は、呼ぶ前にスコープ検査をしたかどうか**だけ**で決まる。12 箇所のうち 1 箇所が
検査を忘れれば、共有リンクの閲覧者が作成者の全ファイルにアクセスできる。

[shares.rs:1216-1255](apps/backend-rs/src/api/shares.rs#L1216-L1255) に共通ヘルパを作る努力はされているが、
すべての呼び出しがそれを通っているわけではない。

- 方向: 「スコープ検査済み」を型で表す(検査を通過した時だけ生成できる `ScopedShare` のような
  値を要求する)。同じ発想の `AuthUid` / `VisibleInode` extractor は 2026-09-13 に
  [api/util.rs:58](apps/backend-rs/src/api/util.rs#L58) /
  [:90](apps/backend-rs/src/api/util.rs#L90) へ**実装済み** (旧 remaining.md 13、現在 20 箇所で使用)
  なので、構想ではなく「共有経路にも同じ型を通す」だけの作業になっている。

## 16. サービス死活監視が毎リクエスト実プローブする

**場所** [src/api/service_health.rs:241](apps/backend-rs/src/api/service_health.rs#L241)

`GET /system/services` は**キャッシュなしで**全登録サービスに実 HTTP プローブを投げる
(タイムアウト 2 秒)。Dashboard は `fetchVolatileStats` を 15 秒間隔でポーリングする
([Dashboard.tsx](apps/frontend-web/src/components/Dashboard/Dashboard.tsx))。

ダッシュボードを N タブ開くと 15 秒ごとに N × サービス数のプローブが飛ぶ。
サービスが落ちていれば毎回 2 秒待ちが N 本並ぶ。

- 方向: 5〜10 秒の TTL キャッシュ + single-flight。バックグラウンドで定期プローブし、
  エンドポイントは最新結果を返すだけにするのが素直。

## 17. `get_children` にページングがなく、ストリーム版と二重実装

**場所** [src/api/files.rs:1063](apps/backend-rs/src/api/files.rs#L1063) と
[:1092](apps/backend-rs/src/api/files.rs#L1092)

- `get_children` と `get_children_stream` が、可視性フィルタと `inode_for_response` を含めて
  **ほぼ同一のロジックを 2 回書いている**。片方だけ直すと挙動が割れる。
- どちらにも **LIMIT / offset がない**。10 万エントリのディレクトリは全件が 1 レスポンスになる。
  フロントは仮想スクロール(`windowing.test.ts`)を持っているのでクライアントは耐えるが、
  サーバーは全件分の JSON をシリアライズし、2
  の再帰集計も全ディレクトリ分走る。

- 方向: 共通部分を 1 つのイテレータに括り、SSE 版はそれを流すだけにする。ページング(cursor)を足す。

## 18. `swr` が 1 ファイルでしか使われていない

**場所** [FileDetailsSidebar.tsx:14](apps/frontend-web/src/components/FileExplorer/FileDetailsSidebar.tsx#L14)

`swr` が依存に入っているが、`import useSWR` はこの 1 箇所だけ。
残り 360 箇所の `useEffect` は手書きの fetch + `useState` で、
重複排除・再検証・キャッシュの方針がコンポーネントごとにばらばら。

`lib/api/client.ts` のリトライ/エラー正規化層は良くできているので、
「どう呼ぶか」は揃っているが「いつ呼ぶ・結果をどう共有するか」が揃っていない。

- 方向: `swr` に寄せて共有キャッシュを効かせるか、使っていないなら依存を落として
  手書き方式に統一する。どちらでもよいが、**1 ファイルだけ別方式**という現状が一番よくない。

## 19. リポジトリ・スクリプトの衛生

| 場所 | 内容 |
| --- | --- |
| `node_modules/` (リポジトリ直下) | 15MB。**対応する `package.json` がない**。`remark` / `highlight.js` 系の残骸で、どのワークスペースからも参照されていない |
| `apps/backend-rs/ai_chat_trace.log` | 870KB。9 の産物 |
| `apps/backend-rs/system_config.db` | **root 所有**で作業ツリーに残っている (7月24日)。`.gitignore` の `*.db` 頼み |
| `apps/backend-rs/branding.__root_backup/` | root 所有のファビコン一式のバックアップディレクトリ。`.gitignore` にも載っていない(`git status --ignored` で `!!` 扱いになるのは親の除外規則のため) |

- 方向: 作業ツリーの生成物は `RAG_CONTAINER_DATA_DIR` 配下など、リポジトリ外に出す。
  root 所有ファイルは開発時の `sudo` 実行の痕跡なので、生成元を特定して uid を揃える。

## 20. ai-worker が画像を base64 JSON で受け渡している

**場所** [apps/ai-worker/main.py:37](apps/ai-worker/main.py#L37) (`image_b64: str`) /
[:251](apps/ai-worker/main.py#L251) / [:291](apps/ai-worker/main.py#L291)

OCR も顔解析も `{"image_b64": "..."}` の JSON で画像を受ける。2026-09-13 にバッチ入力
(`images: [...]`) が入ったが、要素ごとに base64 なのは変わっていないので、
1 リクエストあたりの往復サイズはむしろ増えた。

- base64 で **33% のサイズ増**
- FastAPI/pydantic が JSON 全体をパースするのでピークメモリは (元サイズ × 約 2.33)
- デコード結果をまた一時ファイルに書いてから渡している([:114](apps/ai-worker/main.py#L114), [:259](apps/ai-worker/main.py#L259))

12MP の写真 1 枚 ≈ 5MB なら 1 リクエストで 17MB 前後を JSON として往復する。
写真インデックスはバッチで回るので、ここは素直に効く。

なお `asyncio.to_thread` + `_INFERENCE_LOCK` で推論をイベントループから外している点は
正しく書けており、ai-worker 自体の構造は他より素直。

- 方向: `multipart/form-data` か raw `application/octet-stream` に変更し、
  `UploadFile` としてストリームでファイルに落とす(base64 デコードと中間 `bytes` が両方消える)。

## 21. 細かいもの

- **`sortedFiles` が 2 回ソートしている** —
  [FileExplorer.tsx:1832](apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L1832) で
  ソートしたあと [:1853](apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L1853) で
  もう一度ソート。JS の sort が安定なので結果は正しいが、意図(「ディレクトリ優先 → 指定キー」)が
  読み取りづらく、比較コストも 2 倍。さらに比較関数の中で `new Date(aVal).getTime()` を
  毎回生成しており、`mtime` ソートは O(n log n) 個の `Date` を確保する。
  → 比較キーを事前計算して 1 回のソートにする。
- **`std::env::var` が 167 箇所**(既出 3-7)。ただし `physical_storage_acl_bypass_enabled()` のように
  `OnceLock` でキャッシュしている例もあり、方式が混在している。ホットパス
  (`trace_enabled()` はチャットのイベントごとに呼ばれる)では毎回 `environ` を線形探索して
  `String` を確保している。
- **`unwrap()` 693 / `expect()` 84。** (`lock().unwrap()` は 2026-09-13 の parking_lot 移行で
  0 になったので、ロック取得起因のパニックはもう無い。残りは大半が `Mutex` 以外。)
- **`compiling a regex in a loop` 3 件** — [documents.rs:145](apps/backend-rs/src/workers/rag_index_worker/documents.rs#L145) /
  [:158](apps/backend-rs/src/workers/rag_index_worker/documents.rs#L158) /
  [:173](apps/backend-rs/src/workers/rag_index_worker/documents.rs#L173)。
  ZIP エントリ 1 件ごとに `Regex::new` が走るのでそのまま実行時コスト。`OnceLock` で外に出すだけで直る。
  (`cargo clippy --all-targets` は 2026-09-14 時点で **155 警告**。内訳上位は
  `too_many_arguments` 39 / `taken reference of right operand` 12 / `collapsible_if` 6。
  CI では既存警告を潰すまで non-fatal で回している。)
- **RAG インデックスワーカーが 2 秒間隔で HTTP ポーリング** —
  [rag_index_worker/mod.rs:694](apps/backend-rs/src/workers/rag_index_worker/mod.rs#L694) の
  `IDLE_POLL_SECONDS = 2`(`tasks/claim` を叩く)。
  アイドル時でも 1 日あたり約 43,000 リクエスト。キューは SQLite なので、
  long-poll(サーバー側で数十秒待つ)にすれば同じ応答性でリクエスト数を 2 桁減らせる。
- **`vite.config.ts` の `define: { 'process.env': {} }`** — 全ソースの `process.env` を
  空オブジェクトに置換する。`process.env.NODE_ENV` を見るライブラリが production 判定を失うため、
  開発版のコードがバンドルに入る可能性がある。`process.env.NODE_ENV` は個別に定義した方が安全。

---

## 既存ドキュメントとの突き合わせ結果

本監査と同じ 2026-09-12 に、`audit-remaining-2026-09-10.md`(09-06 / 09-07 監査の未完了項目)を
コードと突き合わせ、**実際に未対応だったものだけ**を [remaining.md](remaining.md) の
12〜32 へ統合して元文書は削除した。

そのとき「もう解消していた」と判定して落とした項目は remaining.md 末尾の
「統合時に落とした項目」に理由ごと残してある (B-9 / 7-2 / 3-9 / 3-12 / 3-6 / 4-1)。
数値が古くなっていただけのもの(`lock().unwrap()` 196 → 77、
`eprintln!`/`println!` 392 → 217、環境変数の直読み 150 → 164、`any` 202 → 213)は
統合先で現在値に直した。

**その後 09-13 の修正でさらに動いている** (2026-09-14 実測):
`lock().unwrap()` **0** (parking_lot へ移行、`8df73bd`)、
`eprintln!`/`println!` **14** に対し `tracing` マクロ **248** (`35f36b3` で tracing へ一本化。
残る 14 件はテストの文字列・`pe_icon` のベンチ出力・`logging.rs` の説明コメント)、
環境変数の直読み **167**。remaining.md 26 の「164 箇所」も同様に古い。

## 問題ではないと判断したもの

読んで確認したうえで、指摘しないもの。

- **i18n の `t('key', '日本語')` 形式 181 箇所** — 全キーが `translation.json` に存在し、
  `translationKeys.test.ts` が守っている。インラインのデフォルトは到達しない。
- **フロントのコード分割** — 341 チャンク、`React.lazy` 92 箇所。
  最大の `capstone.min` 5.1MB も遅延ロードされており、初期チャンクは 848KB。適切。
- **ai-worker のブロッキング処理** — `asyncio.to_thread` で正しくオフロードされている。
- **`stores/db.rs` の writer 設計** — `BEGIN IMMEDIATE` 統一と `WRITER_BUSY_TIMEOUT` の
  根拠がコメントで明示されていて、判断が追える。読み取り接続の共有(3-3)は 2026-09-13 に
  `Database::reader()` の接続プールへ移して解消済み。
- **スキーマ設計そのもの** — `dir_entries` 単一正・`inode_paths` / `inode_visibility` の
  マテリアライズは筋がよい。11 は索引の漏れであって設計の問題ではない。
- **`public/emulatorjs` 296MB など** — git 管理外で GitHub Releases 配布
  (`scripts/web-assets-dist.sh`)。意図どおり。

---

## 着手順の提案

効果 / 労力比で並べると:

1. **[11] FK 索引 6 本を追加** — 新しい `0003_*.sql` に 6 行 (0001 の書き換えはもう走らない)。
   効果は人物管理の削除操作に直結。
2. **[1] `inline_pattern` を open 時に解決** — `OpenFile` に 1 フィールド追加。read の DB 往復が消える。
3. **[9] トレースログの既定 OFF + ハンドル保持 + ローテーション** — 局所的。
4. **[6] URL UUID の払い出しを読み取り経路から外す** — 読み書き競合が 1 つ減る。
   全ディレクトリが対象なので、作成時の払い出し + 既存ぶんの補填マイグレーションをセットで。
5. **[3] + [5] 写真系を SQL に寄せる** — `/photos/summary` の `COUNT(*)` 化だけでも効果が大きく、
   `GET /photos/assets` を隣の `search_photos` と同じ refill ループに揃えるのは同じ場所の作業。
6. **[2] 再帰サイズの扱いを決める** — 設計判断が要るので、方針(遅延 API / 集計テーブル)を先に決める。
7. **[4] gdrive の async 化** — 影響範囲が広い。gdrive バックエンドを実運用する予定の有無で優先度が変わる。

CI は既にあるので([ci.yml](.github/workflows/ci.yml))、上の作業はそのまま
`cargo test` / `pnpm test` / registry 検査に載る。
