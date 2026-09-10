# API 不応答調査 (2026-09-08)

発端: **Whisper 稼働中に死活 API が応答を返さない**。同種の問題を横断調査した結果を重篤度順に列挙する。
修正したら各項目に ✅ を付ける(先書き禁止)。

**状況: 全項目対応済み (2026-09-08)**。`cargo test --lib` 197 passed / フロント `vitest` 105 passed /
`tsc -p tsconfig.app.json --noEmit` クリーン。P0-1 には回帰テストを追加した
(`whisper_service::tests::status_answers_while_a_transcription_holds_the_lock` —
修正前はタイムアウトで落ちるテスト)。

---

## ✅ P0-1 whisper サービスの `status` が推論ロックを取る(直接原因)

- [x] `apps/backend-rs/src/workers/whisper_service.rs:55`

```rust
async fn status(...) {
    let loaded = state.session.lock().await.is_some();   // ← 推論ロック
```

`transcribe` は `state.session` の `tokio::sync::Mutex` を **文字起こし全体(最大 3600 秒)** 保持する
(`whisper_service.rs:150` で lock → `:207` で drop)。したがって文字起こし中の
`GET /api/ai/status` は完了までブロックされ、curl は永久に返らない。

Python 側 ai-worker (`apps/ai-worker/main.py:393`) は `_INFERENCE_LOCK` を **取らずに** status を返す設計
になっており、whisper サービスだけがこの規約から外れている。

**修正**: `ServiceState.loaded: AtomicBool` を追加し、セッションを変化させる箇所すべてで
`mark_loaded()` を呼ぶようにした。`status` はロックを一切待たず、`try_lock()` の可否を
`busy` として返すだけになった。回帰テスト 3 本を同ファイルに追加。

## ✅ P0-2 `load` / `unload` も同じロックで待たされる

- [x] `whisper_service.rs:70`, `whisper_service.rs:83`

`unload` が実際の解放まで待つのは仕様として妥当だが、`load` は文字起こし中に呼ばれると
無応答になる。ステージ主導バッチのスケジューラが GPU グループを切り替える際に
このコールで詰まる。

**修正**: `load` は `try_lock()` に変更し、取れなければ `{"loaded": true, "busy": true}` を即返す
(文字起こし中はモデルが載っているので意味的にも正しい)。`unload` は呼び出し側が実際の
メモリ解放を必要とするため、意図的にロックを待つまま + `mark_loaded(false)` を追加。

## ✅ P0-3 死活監視が busy と down を区別できない

- [x] `apps/backend-rs/src/api/service_health.rs:17` (`PROBE_TIMEOUT = 2s`)

P0-1 の結果、文字起こし中は whisper が必ず 2 秒でタイムアウトし、ダッシュボードに
`down` と誤表示される(実際は正常稼働中)。busy を表現できるステータスが必要。

**修正**: P0-1 で status が即答するようになったので `operational` に戻る。加えて
`ServiceHealth.busy: Option<bool>` を追加して ai-worker 系 status の `busy` を取り込み、
ダッシュボードは稼働中サービスに「処理中」チップを表示する
(`Dashboard.tsx` + `dashboard.services.busy` を ja/en に追加)。

## ✅ P0-4 `/api/v1/internal/ai/status` の probe が直列でフロントのタイムアウトを超える

- [x] `apps/backend-rs/src/ai_chat/status_payload.rs:345,351,363`

```
probe_ollama (最大2s) → probe_qdrant (最大2s) → probe_ai_worker (最大2s)  = 最悪 6s
```

対してフロントは **2000ms** でタイムアウトする
(`apps/frontend-web/src/components/Dashboard/Dashboard.tsx:437`, `components/AIChat/AIChat.tsx:1278`)。
1 つでも遅い依存があると応答が返らず、catch 節で ollama / qdrant / ai_worker を **まとめて down 扱い**
にするため、実際には健全なサービスまで一斉に赤くなる。

**修正**: 3 つの probe を `tokio::join!` で並列化。最悪値が合計 6s から単一タイムアウト 2s になった。

## ✅ P0-5 `ai/status` が MCP の全台ディスカバリを同期的に含む

- [x] `status_payload.rs` の `"mcp": mcp_host_status().await`
- [x] `apps/backend-rs/src/ai_chat/mcp.rs:678` (`status` → `refresh`)

`refresh()` はキャッシュ TTL 60 秒(`mcp.rs:388`)が切れると、設定済み MCP サーバを
**直列ループ**で起動し、tools/resources/prompts を列挙する(`mcp.rs:735`)。
1 台あたりのタイムアウトは 20 秒(`mcp.rs:379`)。単一フライト制御が無いので、
同時ポーリング分だけ子プロセス起動が多重化する。

到達不能な MCP サーバが n 台あると `ai/status` は最悪 `20s × n` 返らない。

**修正**: `status()` は refresh を await せず、キャッシュが古いときだけ
`spawn_refresh()` でバックグラウンド更新を投げてスナップショットを返す。さらに
`McpHost.refresh_lock` を追加して discovery を単一フライト化し(前後で `cache_is_fresh()`
を二重チェック)、同時ポーリングによる子プロセスの多重起動を止めた。
チャット経路の `tool_definitions()` は従来どおり refresh を待つ。

## ✅ P0-6 async 関数の中で同期 `std::process::Command`(ffprobe / exiftool)

- [x] `apps/backend-rs/src/media/metadata_extractor.rs:29`, `:50`
      (`pub async fn extract_metadata` / `extract_inode_rich_metadata`)

`async fn` の内側で `std::process::Command::output()` を **タイムアウト無し**で実行しており、
tokio のワーカースレッドをプロセス終了まで丸ごと占有する。ワーカー数は CPU コア数
(`main.rs:637` の `Runtime::new()`)しかないため、数本詰まるだけで **死活 API を含む全ての API が
返らなくなる**。Whisper が CPU/IO を飽和させている状況ではまさにこれが起きやすい。

呼び出し元はいずれもユーザー起点:

| 呼び出し元 | 種別 |
| --- | --- |
| `src/stores/media_metadata.rs:454` (`ensure_media_metadata`) | GET `/media-metadata`, `/metadata/rich`, 写真 API |
| `src/api/media_meta.rs:262`,`:327`,`:519` | GET ハンドラ |
| `src/api/upload.rs:147`,`:528` | アップロード |
| `src/api/webdav.rs:1407` | WebDAV PUT |
| `src/api/shares.rs:1760` | 共有アップロード |
| `src/api/photos.rs:3493` | 写真アセット登録 |

なお **サムネイル生成は正しく `spawn_blocking` に包まれている**
(`api/files.rs:1233`, `api/photos.rs:4102/4259/4445`)。メタデータ抽出だけが抜け落ちている。

**修正**: `run_probe()` ヘルパーを追加し、ffprobe/exiftool を `tokio::process::Command` +
`kill_on_drop` + `tokio::time::timeout(20s)` で実行するようにした(タイムアウト時は子を kill)。
ZIP/Gerber の全エントリ走査は `spawn_blocking`(`scan_zip_for_gerber`)に移した。
これでランタイムのワーカースレッドを掴む同期処理はこの経路から消えた。

---

## ✅ P1-1 単一接続 SQLite ストアで読み書きが直列化する

- [x] `src/stores/photo_store.rs:369`, `src/stores/media_metadata.rs:72`,
      `src/stores/task_queue_store.rs:24`, `src/stores/dedup_stats_sqlite.rs:8`

`SqliteMetadataStore` だけは読み取り専用接続を分離済み(`metadata_store_sqlite.rs:84`)だが、
上記 4 ストアは読み書きを 1 本の `Mutex<Connection>` で共有している。
インデックス中の書き込みバースト(transcript upsert / タスクキューの claim・ack)と
ダッシュボードの読み取りが同じ mutex で直列化し、`busy_timeout = 5000`
(`stores/db.rs:31`)の分だけ async ハンドラのスレッドが固まる。

**修正**: 4 ストアすべてに `read_conn` (`Database::open_reader()`) と `reader()` を追加し、
読み取り専用メソッドをそちらへ回した(metadata store と同じ形)。対象は
photo_store 23 / task_queue_store 2 / media_metadata 4 / dedup 2 メソッド。
書き込み判定は各メソッド本文と、`conn` を渡すヘルパーまで機械的に走査して選別した。
`open_reader()` は `query_only = ON` なので、取りこぼしがあれば実行時に即失敗する。

名前に反して writer のまま残したもの:
`photo_store::list_similarity_groups` は `prune_invalid_pending_similarity_groups` /
`backfill_missing_pending_similarity_groups` を呼んで UPDATE/DELETE/INSERT する。
`task_queue_store::queue_status` も期限切れリースを DELETE する。

## ✅ P1-2 タイムアウトを設定していない reqwest 呼び出し

- [x] `src/ai_chat/rag_search.rs:877` → `QDRANT_REQUEST_TIMEOUT = 30s`
- [x] `src/common/embedding_native.rs:289` → クライアントに `timeout(300s)`
      (バッチ埋め込みは正当に遅いので緩め)
- [x] `src/ai_chat/attachments.rs:197`(Ollama vision)と `src/ai_chat/ollama.rs:308`(chat)
      → `common::http::INFERENCE_REQUEST_TIMEOUT = 600s` を新設して適用
- [x] `src/bootstrap/google_oauth.rs:202` → `timeout(15s)`
- [x] `src/api/photos.rs:4905` (Nominatim) — **調査時の誤検出**。`nominatim_client()`
      (`photos.rs:4710`) がクライアント側で 5s を設定しており、`.send()` はそれを継承する。
      `NOMINATIM_SERIAL_LOCK` が永久保持される経路は存在しない。コード変更なし。

## ✅ P1-3 Google Drive バックエンドが同期 reqwest を async 経路で使う

- [x] `src/storage/google_drive_backend.rs:6` (`reqwest::blocking::Client`)

`StorageBackend` / `MetadataStore` の同期トレイト実装として呼ばれるため、
呼び出しスレッドは HTTP 往復のあいだ停止する。

**修正**: `connect_timeout(10s)` を追加(`:743` の `timeout(120s)` はクライアント全体に
効いていたので当初の「1 箇所だけ」は誤読)。到達不能なエンドポイントで 120 秒スレッドを
掴む挙動がなくなった。

**残る構造的制約**: これは FUSE 側(fuser の専用スレッド)から使われる同期トレイトで、
API から触る経路(`system.rs:613` の disk-usage が `statfs` を呼ぶ)は既に
`spawn_blocking` の内側にある。完全な async 化はトレイト自体の変更になるため見送り。

## ✅ P1-4 ドキュメント抽出の `timeout_seconds` が未使用

- [x] `src/workers/rag_index_worker.rs:3767` (`extract_pdf_text`)
- [x] `src/workers/rag_index_worker.rs:3815` (`extract_with_soffice`)

引数 `_timeout_seconds` を受け取るだけで使っておらず、`soffice` がハングすると
rag_index_worker のスレッドが無期限に止まる。

**修正**: `run_extraction_command()` を追加。stdout/stderr を専用スレッドで吸い出しつつ
(パイプ詰まりによるデッドロック回避)`try_wait()` で期限を監視し、超えたら kill して
`timed out after Ns and was killed` を返す。両呼び出し元を差し替え、テスト 2 本を追加。

## ✅ P1-5 whisper サービスがアップロード全体をメモリに載せる

- [x] `src/workers/whisper_service.rs:124` (`field.bytes().await`) /
      `:231` (`DefaultBodyLimit::max(8GB)`)

数 GB の動画で同サイズの RSS スパイクが出る。同一ホストに同居している場合、
スワップ/OOM 経由で他サービスの不応答を引き起こす。

**修正**: `field.chunk()` ループで temp ファイルへ逐次書き出しに変更。途中失敗時は
書きかけの temp ファイルを削除する。

## ✅ P1-6 ai-worker status → backend `/config` の循環依存

- [x] `apps/ai-worker/main.py:410` → `ai_worker_common.py:179` (`timeout=2`)

backend の `probe_ai_worker`(2s タイムアウト)が ai-worker の status を叩き、
その status が backend の `/config` を 2s タイムアウトで叩く。backend が重いと
両者が互いのタイムアウト境界に張り付く。

**修正**: `fetch_remote_config()` に TTL 30 秒のキャッシュを入れた。タイムスタンプは
リクエスト前に打つので、backend が不応答でも status ポーリング 1 回ごとではなく
TTL ごとに 1 回しか試行しない。バッチ開始時の `/api/ai/load` だけ `force=True` で
最新設定を取り直す。

## ✅ P1-7 フロントの死活ポーリングが直列

- [x] `apps/frontend-web/src/components/Dashboard/Dashboard.tsx:435-505`

`fetchVolatileStats` が `ai/status` → `system/services` → `system/stats` を順番に await するため、
先頭が遅いと後続の表示も連鎖して遅れる。

**修正**: `fetchAiStatus` / `fetchServiceHealth` / `fetchSystemStats` / `fetchOfficeStatus` に
分割し、`Promise.allSettled` で並列実行。各リクエストの try/catch は元のまま。
