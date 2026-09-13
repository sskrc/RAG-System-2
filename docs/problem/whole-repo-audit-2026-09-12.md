# リポジトリ全体監査 (2026-09-12) — 白紙の目で見た違和感

既存の設計方針・メモ・`docs/problem/*.md` の結論を **いったん無効として** リポジトリ全体を
読み直し、「普通に考えておかしい実装」「非効率な実装」を洗い出したもの。

対象と規模:

| | |
| --- | --- |
| `apps/backend-rs` | Rust 138 ファイル / 77,911 行 |
| `apps/frontend-web` | TS/TSX 93,643 行、ビルド後 341 チャンク |
| `apps/ai-worker` | Python 2,446 行 |
| `async-setup.sh` | 4,336 行 / 139 関数 / 設定 197 項目 |
| テスト | Rust 217 関数 / フロント 22 ファイル・310 ケース / **CI なし** |

本書は**新規に見つかったもの**を中心に書く。既存ドキュメントと重なる項目は「既出」と明記し、
末尾の 「既存ドキュメントの陳腐化」 に、実態と合わなくなった記述をまとめた。

---

## 重大度サマリ

| # | 項目 | 層 | 影響 |
| --- | --- | --- | --- |
| 1 | FUSE `read()` がチャンクごとに SQLite 3 クエリ | VFS | 1GB 読み出しで約 24,000 クエリ |
| 2 | ディレクトリ一覧がサブディレクトリ数だけ再帰集計 | API | 一覧 1 回で部分木全走査 × N |
| 3 | 写真系 8 箇所が全件ロード + N+1 + Rust 側集計 | API | `/photos/summary` が数十万クエリ |
| 4 | gdrive バックエンドがブロッキング HTTP | Storage | tokio ワーカーを最大 120 秒占有 |
| 5 | LIMIT 後に可視性フィルタ → ページング破綻 | API | 取りこぼし・件数不整合 |
| 6 | GET ハンドラが書き込みロックを取る | API | 読み取りが FUSE 書き込みと競合 |
| 7 | MIME 判定が 2 実装 → 経路で Content-Type が変わる | API | プレビュー可否が経路依存 |
| 8 | AI チャットのプロンプトが日本語固定 | AI | 言語設定が効かない |
| 9 | トレースログが既定 ON・相対パス・無回転 | AI | 無制限にファイルが育つ |
| 10 | ~~設定レジストリと実装の乖離~~ **2026-09-13 解消・CI で検査** | 設定 | — |
| 11 | FK 子カラムの索引欠落 | DB | 削除でフルスキャン |
| 12 | ディスク使用量 API が木全体を JSON 化 | API/UI | 大規模ツリーで常に失敗 |
| 13 | CI がない | 開発基盤 | 既存 527 テストが自動実行されていない |
| その他 | 14〜21 | — | 中〜小 |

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
しかもこれは `SqliteMetadataStore::read_conn` の `Mutex` 1 本の下で直列化され、その間ほかの
API リクエストの読み取りも止まる。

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

**場所** [src/api/files.rs:85-95](apps/backend-rs/src/api/files.rs#L85-L95) →
[src/stores/metadata_store_sqlite.rs:1086](apps/backend-rs/src/stores/metadata_store_sqlite.rs#L1086)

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
[shares.rs:2208](apps/backend-rs/src/api/shares.rs#L2208) / [:2392](apps/backend-rs/src/api/shares.rs#L2392) /
[:2418](apps/backend-rs/src/api/shares.rs#L2418)

`list_assets_for_index_catalog` は **LIMIT なし**で `photo_asset_view` を全件 SELECT する
([photo_store/assets.rs:626](apps/backend-rs/src/stores/photo_store/assets.rs#L626))。
このビューは 1 行ごとに相関サブクエリを 2 本(`inode_paths` / `dir_entries`)持つ
([0001_init.sql](apps/backend-rs/src/stores/migrations/0001_init.sql))。
そのうえ呼び出し側は 1 行ごとに `asset_visible()`
([photos/visibility.rs:7](apps/backend-rs/src/api/photos/visibility.rs#L7)) を回し、
これがさらに `get_inode()`(=3 クエリ) と `asset_index_visible_for_user()` を引く。

最悪の例が **`GET /photos/summary`** ([assets.rs:504-520](apps/backend-rs/src/api/photos/assets.rs#L504-L520))。
返り値は `{"asset_count": N}` の整数 1 個だけなのに、

- 全アセット行を 36 カラム分マテリアライズ (5 万枚なら `String` 数十万個)
- ビューの相関サブクエリ 10 万回
- 可視性のために `get_inode` 5 万回 = SQL 15 万本

を毎回やる。`PhotoExplorer` はマウントのたびにこれを呼ぶ
([PhotoExplorer.tsx:258](apps/frontend-web/src/components/Photos/PhotoExplorer.tsx#L258))。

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
[main.rs:485](apps/backend-rs/src/main.rs#L485) で `RoutingMetadataStore` の backend list に入る
= **`state.metadata` の一部になる**。

一方 API の 219 個の `async fn` ハンドラはストアを同期呼び出ししている
(`state.metadata.` / `state.photo_store.` の呼び出しは 251 箇所、うち `spawn_blocking` は 13)。
つまり gdrive 配下の inode に対する `lookup` / `readdir` / `get_inode` は、
**tokio のワーカースレッド上で同期の Google Drive API 往復をそのまま待つ**。

タイムアウトは `connect_timeout` 10 秒 / `timeout` **120 秒**。
`tokio::runtime::Runtime::new()`([main.rs:646](apps/backend-rs/src/main.rs#L646)) は
ワーカー数 = CPU コア数なので、4 コア機なら **Drive が詰まった 4 リクエストでランタイム全停止**する。

- 方向: `reqwest` の `blocking` feature を落とし、gdrive クライアントを async にして
  バックエンド境界を `async_trait` にする。移行が重いなら、少なくとも gdrive に触れうる
  ハンドラを `spawn_blocking` に包み、`timeout` を 120 秒から現実的な値に下げる。
- 参考: `blocking` feature を必要としているのはこの 1 ファイルだけ。

## 5. LIMIT/OFFSET の後に Rust で可視性フィルタしているためページが壊れる

**場所** [src/api/photos/assets.rs:96-107](apps/backend-rs/src/api/photos/assets.rs#L96-L107)、
同 [:519](apps/backend-rs/src/api/photos/assets.rs#L519)、
[photos/albums.rs:316](apps/backend-rs/src/api/photos/albums.rs#L316)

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

[remaining.md](remaining.md) の 13「可視性判定が 3 実装に分岐」は
*どこで判定するか*の話だが、これは *いつ判定するか*の問題で、別件。

- 方向: 可視性を SQL 述語に入れて LIMIT/OFFSET の前に効かせる。
  それが難しい間は、`has_more` をフィルタ後件数ではなく **SQL 側が LIMIT いっぱい返したか**で
  判定し、フィルタで減った分を追加取得するループにする。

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
([stores/db.rs:175](apps/backend-rs/src/stores/db.rs#L175))。

払い出しは「まだ `file_uuid` を持たないディレクトリ」に限られるので、同じディレクトリで
何度も起きるわけではない。ただし

- FUSE / SMB / WebDAV で作られたディレクトリは UUID を持たないため、**Web UI から初めて開いた
  一覧表示で、サブディレクトリの数だけ書き込みトランザクションが連続する**
- その間、マウント全体のメタデータ書き込みが writer ミューテックス待ちになる
- 「読み取り API が書き込む」ので、読み取り専用として扱えない(レプリカ・read-only 運用ができない)

`docs/problem/remaining.md` の「4. 共有 writer と async ハンドラの同期呼び出し」は
*書き込みハンドラ*を想定しているが、実際には**読み取りハンドラも writer を取っている**。

- 方向: URL 用 UUID の払い出しはディレクトリ作成時(`mkdir` / FsEvent)に済ませ、
  読み取り経路からは外す。既存データの補填は 1 回のマイグレーションか起動時バッチで。

## 7. MIME 判定が 2 実装あり、経路で Content-Type が変わる

**場所** [src/api/files.rs:660-741](apps/backend-rs/src/api/files.rs#L660-L741)(手書き `match` 約 100 腕)
vs `mime_guess` を使う 9 箇所
([webdav.rs:1254](apps/backend-rs/src/api/webdav.rs#L1254),
[shares.rs:758](apps/backend-rs/src/api/shares.rs#L758),
[pages.rs:427](apps/backend-rs/src/api/pages.rs#L427),
[wopi.rs](apps/backend-rs/src/api/wopi.rs),
[ai_chat/fs_helpers.rs:946](apps/backend-rs/src/ai_chat/fs_helpers.rs#L946),
[media_metadata.rs:945](apps/backend-rs/src/stores/media_metadata.rs#L945) ほか)

`mime_guess` は依存に入っているのに、**メインのファイル配信 `/api/fs/files/{uuid}` だけが
手書きテーブルを使う**。したがって同じファイルでも

- Web UI 経由 → 手書きテーブルの判定
- WebDAV / 共有リンク / 公開ページ経由 → `mime_guess` の判定

で `Content-Type` が変わる。手書き側にない拡張子は `application/octet-stream` になるため、
「Web UI ではプレビューできないが共有リンクでは開ける(逆も)」という再現しにくい差が出る。

- 方向: `mime_guess` に一本化し、手書きテーブルは `mime_guess` が外す既知の例外
  (`.pmx` → `application/x-mmd-model` のような独自型)だけを上書きする薄い層に縮める。

## 8. AI チャットのプロンプトが日本語固定で、i18n を無視している

**場所** [src/ai_chat/prompt.rs:249](apps/backend-rs/src/ai_chat/prompt.rs#L249) /
[:382](apps/backend-rs/src/ai_chat/prompt.rs#L382) /
[:156](apps/backend-rs/src/ai_chat/prompt.rs#L156)、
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
  [FileDetailsSidebar.tsx:770](apps/frontend-web/src/components/FileExplorer/FileDetailsSidebar.tsx#L770) の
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

## [x] 10. 設定レジストリと実装の乖離 — 未掲載 37 件 / 死んだ設定 5 件 (2026-09-13 解消)

`async-setup.sh` の `settings_table()` が設定の単一の表、という設計になっているのに
実装と両方向にずれていた、という指摘。**2026-09-13 に解消し、以後は CI で検査する。**

### やったこと

1. [`scripts/check-settings-registry.sh`](../../scripts/check-settings-registry.sh)
   (+ 抽出器 [`scripts/settings-registry-scan.awk`](../../scripts/settings-registry-scan.awk))
   を追加。bash / awk / grep だけで動く。検査は 3 方向:
   - (a) コードが読む env 名 ⊆ `settings_table` ∪ 許可リスト
   - (b) `settings_table` (書き込み先 `x` を除く) ⊆ どこかから参照される名前
   - (c) 名前を静的に決められない呼び出し (`match` 式や局所変数経由) が
     許可リストの `@dynamic` で説明済みか — 黙って捨てずに件数と位置を出す
   読み出しヘルパの名前は決め打ちにせず、「`名前: &str` を引数に取り、その引数を
   `env::var` / 既知ヘルパへ渡している関数・クロージャ」を実コードから不動点まで
   辿って導出する (現在 15 個)。`const X: &str = "ENV_NAME"` 経由の指定や、
   env 名が第 1 引数でない呼び出し (`get_oidc_param(state, db_key, env_key, msg)`)
   も引数リスト全体を見て解決する。
2. `.github/workflows/ci.yml` に `registry` ジョブを追加。
   `bash -n` (ホスト側 + コンテナ側ヒアドキュメント)、上記チェッカー、
   `docs/settings-reference.toml` が `settings_table` と一致しているかの diff を回す。
   ずれは 0 にしたので **fatal**。

### 突き合わせ結果 (検査導入時)

監査時の「未掲載 37 件」は `env::var("...")` の直書きだけを数えたもの。
ヘルパ経由・定数経由・Python 側まで数えると **70 件**あった。内訳:

- **55 件を `settings_table` に追加** — 監査が名指ししていた
  `FS_PHYSICAL_STORAGE_ACL_BYPASS` / `FS_CORS_ALLOWED_ORIGINS` /
  `FS_COLLABORA_ACCEPT_INVALID_CERTS` / `RAG_AUDIT_LOG_RETENTION_DAYS` /
  `AI_EDIT_BACKUP_*` / `PHOTO_PREVIEW_*` / `AI_OLLAMA_NUM_CTX*` /
  `AI_AGENT_MAX_STEPS` / `AI_CHAT_GPU_PRIORITY*` / `FS_WEBDAV_AUTH_CACHE_SECONDS` /
  `FS_UPLOAD_TEMP_DIR` / `RAG_FFMPEG_HWACCEL` をすべて含む。
  既定値はコード側の `unwrap_or(...)` と同じ値にしてある (挙動は変えていない)。
- **15 件を [`scripts/settings-registry-allow.txt`](../../scripts/settings-registry-allow.txt) に理由付きで登録** —
  OS / ライブラリ標準 (`HOME` `PATH` `LD_LIBRARY_PATH` `XDG_CACHE_HOME` `HF_HOME`
  `HUGGINGFACE_HUB_CACHE` `CUDA_VISIBLE_DEVICES`)、テスト専用 (`PE_ICON_*`)、
  systemd ユニットがサービスごとに値を変えて渡すもの
  (`AI_WORKER_MODE` `AI_WORKER_SERVICE_PORT` `WHISPER_SERVICE_PORT`)、
  表にある設定の後方互換エイリアスで実際には読まれないもの
  (`AI_MCP_SERVERS_JSON` = `AI_MCP_CONFIG_JSON`、
  `AI_TRANSCRIPTION_MODEL_PATH` = `WHISPER_CPP_MODEL`、
  `SSSD_LDAP_SEARCH_BASE` = `AUTHENTIK_LDAP_BASE_DN`)。

「表にあるのに誰も読まない」は 5 件ではなく **6 件**あり (シェル側での参照まで見た上で)、
6 件とも表から削除した:

```
AI_AGENT_NATIVE_TOOLS            AI_CHAT_IMAGE_INPUT_MODE
AI_AGENT_STREAM_PROGRESS_TEXT    AI_INDEX_BACKEND_ACTIVITY_CHECK
AI_AGENT_STREAM_TOKEN_CHARS      SEARXNG_HOST
```

`SEARXNG_HOST` は SearXNG のバインドが docker-compose 側で `0.0.0.0` 固定のため
最初から効いていなかった。削除した 6 件は
[`scripts/setup/load_toml_config.py`](../../scripts/setup/load_toml_config.py) の
`REMOVED` に入れてあるので、古い TOML に残っていても「未知の設定」ではなく
理由付きのエラーになる。

静的に解決できない呼び出しは 3 箇所だけ (すべて `native_binaries.rs` の
`match self { ... => *_ENV }` と、テストの `with_env()`)。名前自体は同ファイルの
`const *_ENV` から拾えているので、ファイル単位で `@dynamic` に登録してある。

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

- 方向: 上記 6 カラムに単純索引を追加。`0001_init.sql` を直接書き換える運用
  ([stores/db.rs:24-27](apps/backend-rs/src/stores/db.rs#L24-L27))なのでコストは低い。

## 12. ディスク使用量 API が木全体を JSON にして返す

**場所** [src/api/system.rs:597-666](apps/backend-rs/src/api/system.rs#L597-L666) /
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

## 13. CI がない

`.github/` が存在しない。一方で:

- Rust: `#[test]` / `#[tokio::test]` が **217 個**、34 ファイル
- フロント: vitest のテストが **22 ファイル / 310 ケース**(テーマ不変条件・ショートカット・
  i18n キー・KiCad/EAGLE パーサ・ページングなど、回帰を防ぐ意図が明確なもの)
- clippy: 警告 **156 件** (`--all-targets`。`too_many_arguments` 36、`compiling a regex in a loop` 3 など)

これらを自動で回す仕組みが**どこにもない**。`docs/problem/remaining.md` の「フロントエンド設計」節には
「退行を止めている機構(消さないこと)」として `styleConventions.test.ts` などが挙げられているが、
人が手で `pnpm test` を打たない限り実際には何も止めていない。

- 方向: `cargo test` / `cargo clippy -- -D warnings` (まず既存警告を許容して段階導入) /
  `pnpm test` / `pnpm lint` / `tsc -b` を回す最小のワークフロー 1 本。
- 併せて: `compiling a regex in a loop` 3 件はそのまま実行時コスト
  (`Regex::new` がループごとに走る)。`OnceLock` で外に出すだけで直る。

## 14. 死んだコード: `rebuild_worker`

**場所** [src/workers/rebuild_worker.rs:9](apps/backend-rs/src/workers/rebuild_worker.rs#L9)

```rust
/// NOTE: not started by `main.rs` today (no caller); kept compiling so the
/// mirror rebuild can be wired up once FUSE writes fan out to every mirror.
pub fn start_rebuild_worker(...)
```

コメントは正直だが、結果として **ミラー再同期は動いていない**。
`docs/problem/remaining.md` の「1. ミラーリング: FUSE / SMB 経由の書き込みが 1 プールにしか行かない ★」
とセットで、「ミラー構成は書き込みが片系にしか行かず、再同期ワーカーも止まっている」状態。
機能としてストレージプールのミラーリングを UI に出している以上、これは実装の穴として扱うべき。

## 15. 認証なし公開経路が、所有者になりすまして内部ハンドラを呼ぶ

**場所** [src/api/shares.rs:1217](apps/backend-rs/src/api/shares.rs#L1217) と、その 12 箇所の呼び出し

```rust
fn make_fake_user_headers(headers, uid) -> HeaderMap {
    fake_headers.insert("X-User-ID", uid);   // = share.created_by
    ...
}
```

共有リンク(無認証)のハンドラが、**共有作成者の uid を詐称したヘッダを合成して**内部ハンドラを呼ぶ。
権限の境界は、呼ぶ前にスコープ検査をしたかどうか**だけ**で決まる。12 箇所のうち 1 箇所が
検査を忘れれば、共有リンクの閲覧者が作成者の全ファイルにアクセスできる。

[shares.rs:1179-1213](apps/backend-rs/src/api/shares.rs#L1179-L1213) に共通ヘルパを作る努力はされているが、
すべての呼び出しがそれを通っているわけではない。

- 方向: 「スコープ検査済み」を型で表す(検査を通過した時だけ生成できる `ScopedShare` のような
  値を要求する)。[remaining.md](remaining.md) 13 の `VisibleInode` extractor 構想と同じ発想で、
  共有経路にも適用する。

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

**場所** [src/api/files.rs:1065](apps/backend-rs/src/api/files.rs#L1065) と
[:1094](apps/backend-rs/src/api/files.rs#L1094)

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
残り 368 箇所の `useEffect` は手書きの fetch + `useState` で、
重複排除・再検証・キャッシュの方針がコンポーネントごとにばらばら。

`lib/api/client.ts` のリトライ/エラー正規化層は良くできているので、
「どう呼ぶか」は揃っているが「いつ呼ぶ・結果をどう共有するか」が揃っていない。

- 方向: `swr` に寄せて共有キャッシュを効かせるか、使っていないなら依存を落として
  手書き方式に統一する。どちらでもよいが、**1 ファイルだけ別方式**という現状が一番よくない。

## 19. リポジトリ・スクリプトの衛生

| 場所 | 内容 |
| --- | --- |
| [git-update.sh:1](git-update.sh#L1) | シェバンが `#bin/bash` (`!` 欠落)。`#!` でないのでただのコメント。3 行のうち `git add .` 無条件は既出(4-3)だが、シェバン欠落は別の話 |
| `node_modules/` (リポジトリ直下) | 15MB。**対応する `package.json` がない**。`remark` / `highlight.js` 系の残骸で、どのワークスペースからも参照されていない |
| `apps/backend-rs/ai_chat_trace.log` | 870KB。9 の産物 |
| `apps/backend-rs/system_config.db` | **root 所有**で作業ツリーに残っている (7月24日)。`.gitignore` の `*.db` 頼み |
| `apps/backend-rs/branding.__root_backup/` | root 所有のファビコン一式のバックアップディレクトリ。`.gitignore` にも載っていない(`git status --ignored` で `!!` 扱いになるのは親の除外規則のため) |

- 方向: 作業ツリーの生成物は `RAG_CONTAINER_DATA_DIR` 配下など、リポジトリ外に出す。
  root 所有ファイルは開発時の `sudo` 実行の痕跡なので、生成元を特定して uid を揃える。

## 20. ai-worker が画像を base64 JSON で受け渡している

**場所** [apps/ai-worker/main.py:35](apps/ai-worker/main.py#L35) (`image_b64: str`) /
[:222](apps/ai-worker/main.py#L222) / [:262](apps/ai-worker/main.py#L262)

OCR も顔解析も `{"image_b64": "..."}` の JSON で画像を受ける。

- base64 で **33% のサイズ増**
- FastAPI/pydantic が JSON 全体をパースするのでピークメモリは (元サイズ × 約 2.33)
- デコード結果をまた一時ファイルに書いてから渡している([:97](apps/ai-worker/main.py#L97), [:249](apps/ai-worker/main.py#L249))

12MP の写真 1 枚 ≈ 5MB なら 1 リクエストで 17MB 前後を JSON として往復する。
写真インデックスはバッチで回るので、ここは素直に効く。

なお `asyncio.to_thread` + `_INFERENCE_LOCK` で推論をイベントループから外している点は
正しく書けており、ai-worker 自体の構造は他より素直。

- 方向: `multipart/form-data` か raw `application/octet-stream` に変更し、
  `UploadFile` としてストリームでファイルに落とす(base64 デコードと中間 `bytes` が両方消える)。

## 21. 細かいもの

- **`sortedFiles` が 2 回ソートしている** —
  [FileExplorer.tsx:2096](apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L2096) で
  ソートしたあと [:2117](apps/frontend-web/src/components/FileExplorer/FileExplorer.tsx#L2117) で
  もう一度ソート。JS の sort が安定なので結果は正しいが、意図(「ディレクトリ優先 → 指定キー」)が
  読み取りづらく、比較コストも 2 倍。さらに比較関数の中で `new Date(aVal).getTime()` を
  毎回生成しており、`mtime` ソートは O(n log n) 個の `Date` を確保する。
  → 比較キーを事前計算して 1 回のソートにする。
- **`std::env::var` が 164 箇所**(既出 3-7)。ただし `physical_storage_acl_bypass_enabled()` のように
  `OnceLock` でキャッシュしている例もあり、方式が混在している。ホットパス
  (`trace_enabled()` はチャットのイベントごとに呼ばれる)では毎回 `environ` を線形探索して
  `String` を確保している。
- **`unwrap()` 684 / `expect()` 81。** `lock().unwrap()` は 77 まで減っている
  (09-10 時点の「196 箇所」は古い)。
- **ロギングは `eprintln!` 147 + `println!` 70 = 217 に対し `tracing` マクロは 8。**
  `tracing-subscriber` は依存にあり `rag_index_worker` の `main` で初期化までしているのに、
  そのワーカー自身も `eprintln!` で書いている。
- **RAG インデックスワーカーが 2 秒間隔で HTTP ポーリング** —
  [rag_index_worker/mod.rs:512](apps/backend-rs/src/workers/rag_index_worker/mod.rs#L512)。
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
数値が古くなっていただけのもの(`lock().unwrap()` 196 → **77**、
`eprintln!`/`println!` 392 → **217**、環境変数の直読み 150 → **164**、`any` 202 → **213**)は
統合先で現在値に直した。

## 問題ではないと判断したもの

読んで確認したうえで、指摘しないもの。

- **i18n の `t('key', '日本語')` 形式 181 箇所** — 全キーが `translation.json` に存在し、
  `translationKeys.test.ts` が守っている。インラインのデフォルトは到達しない。
- **フロントのコード分割** — 341 チャンク、`React.lazy` 92 箇所。
  最大の `capstone.min` 5.1MB も遅延ロードされており、初期チャンクは 848KB。適切。
- **ai-worker のブロッキング処理** — `asyncio.to_thread` で正しくオフロードされている。
- **`stores/db.rs` の writer 設計** — `BEGIN IMMEDIATE` 統一と `WRITER_BUSY_TIMEOUT` の
  根拠がコメントで明示されていて、判断が追える。読み取り接続の共有(3-3)は既出。
- **スキーマ設計そのもの** — `dir_entries` 単一正・`inode_paths` / `inode_visibility` の
  マテリアライズは筋がよい。11 は索引の漏れであって設計の問題ではない。
- **`public/emulatorjs` 296MB など** — git 管理外で GitHub Releases 配布
  (`scripts/web-assets-dist.sh`)。意図どおり。

---

## 着手順の提案

効果 / 労力比で並べると:

1. **[11] FK 索引 6 本を追加** — `0001_init.sql` に 6 行。効果は人物管理の削除操作に直結。
2. **[1] `inline_pattern` を open 時に解決** — `OpenFile` に 1 フィールド追加。read の DB 往復が消える。
3. **[9] トレースログの既定 OFF + ハンドル保持 + ローテーション** — 局所的。
4. **[6] URL UUID の払い出しを読み取り経路から外す** — 読み書き競合が 1 つ減る。
5. **[13] 最小 CI** — 以降の退行を止める土台。既存 527 テスト + clippy がそのまま資産になる。
6. **[3] 写真系の集計を SQL に寄せる** — `/photos/summary` の `COUNT(*)` 化だけでも効果が大きい。
7. **[2] 再帰サイズの扱いを決める** — 設計判断が要るので、方針(遅延 API / 集計テーブル)を先に決める。
8. **[4] gdrive の async 化** — 影響範囲が広い。gdrive バックエンドを実運用する予定の有無で優先度が変わる。
