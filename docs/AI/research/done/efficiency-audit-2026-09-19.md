# 効率性の監査 (2026-09-19)

**問い**: このプロジェクトは効率的に実装されているか。
**範囲**: バックエンド (API / ストア / ワーカー / VFS / ai_chat)、Python AI ワーカー、ビルド・デプロイ設定、フロントの実行時挙動。
**方法**: コード読み + `rag-system-dev` (`/mnt/rag`、backend PID 333646、稼働 2 日 9 時間) の実測。
実測は journal (ANSI を剥がして集計)、`/proc/<pid>/smaps`、`metadata.db` (sqlite3 CLI が無いので python3 で読み取り専用オープン)。
既知の項目 ([remaining.md](../open/remaining.md) の W-1 / 4 / W-4) は再掲しない。
**修正は [plan/done/efficiency-fixes-2026-09-19.md](../../plan/done/efficiency-fixes-2026-09-19.md) と [prs/efficiency-fixes-2026-09-19.md](../../prs/efficiency-fixes-2026-09-19.md)** (2026-09-19 に全段完了)。

**結論の要約**: 大枠 (コード分割・ストリーミング配信・タスクキューの設計・スレッド境界・モデルのロード一回化) は健全で、
アイドル時の CPU もほぼ 0。問題は**同じ仕事を複数回やっている**箇所に集中している —
RAG インデックスの 3.4 倍実行、写真派生物トリガの 2.9 倍、exiftool の 2〜3 回起動、起動ごとの全モデル読み込み。
それと、解放済みヒープを OS に返していない 470 MB。

## 規模 (2026-09-19 実測)

| | |
| --- | --- |
| inodes 518 / blobs 517 / photo_assets 515 / audit_logs 14,518 | `metadata.db` 12.7 MB |
| backend RSS 792 MB (匿名 773 MB / ファイル 19 MB)、VmHWM 1.07 GB、cgroup peak 4.7 GB | CPU 累計 25 分 (平均 0.7%) |
| 10 秒サンプルの全スレッド CPU | 0〜2 tick (アイドルのポーリングは実害なし) |

---

## A. 同じ仕事を複数回している (影響大)

### A-1. RAG インデックスが 1 ファイルあたり平均 3.4 回走っている ★

**実測** (`audit_logs`、2026-09-17 のアップロード 516 件に対して):

| action | 回数 / 対象ファイル | 実行回数の分布 (回数: ファイル数) |
| --- | --- | --- |
| CAPTION (ビジョンモデル) | 1,733 / 513 | 1: 47 ・ 2: 77 ・ 3: 71 ・ **4: 274** ・ 5: 43 ・ 8: 1 |
| EMBED / UPSERT / COMPLETE | 1,746 / 519 | 同上 |

journal では `Queued by the RAG reconcile pass (no current index state)` が **1,222 件 / 467 ino**、
14 パスのうち最初の 5 パスは毎回 `queued=200`。同じ 200 件 (`ORDER BY i.ino LIMIT 200`) を 30 分ごとに再投入していた。

**原因は 3 つ重なっている**:

1. [`rag_reconcile_worker.rs:82-108`](../../../../apps/backend-rs/src/workers/rag_reconcile_worker.rs#L82-L108) は
   「`rag_index_state` に行が無い & mtime が 10 分以上前」だけを見る。**同じファイルの `rag_index` タスクが
   キューに pending / 実行中かどうかは見ない**。バックログ (500 件のキャプション生成は数時間) の間、
   30 分ごとに同じファイルを積む。
2. [`:170`](../../../../apps/backend-rs/src/workers/rag_reconcile_worker.rs#L170) と
   [`rag_event_worker.rs:389`](../../../../apps/backend-rs/src/workers/rag_event_worker.rs#L389) は
   タスク id を `Uuid::new_v4()` で作る。[`task_queue_store.rs:63-85`](../../../../apps/backend-rs/src/stores/task_queue_store.rs#L63-L85)
   の `ON CONFLICT(id) DO UPDATE` は id が同じときしか効かないので、**同一ファイルのタスクが何本でも並ぶ**。
3. インデックスワーカーは開始時に `rag_index_state` を読まない
   (`record_rag_index_state` / `clear_rag_index_state` の呼び出しはあるが、**読む関数が存在しない**)。
   重複タスクを受け取ると、ダウンロード → キャプション → 埋め込み → Qdrant upsert をフルに繰り返す。
   動画の書き起こしと frame caption だけは (size, mtime) 指紋で再利用される
   ([`ingestion.rs:946-996`](../../../../apps/backend-rs/src/workers/rag_index_worker/ingestion.rs#L946-L996)) が、
   **静止画のキャプションは永続化されていない** (`media_frame_captions` は動画用で 2 行のみ)。

**補足**: ino=523 (`.psd`、29 MB) は 7 回キューされた。状態行は最初のキューから 3.9 時間後に書かれており、その間ワーカーが写真バッチや GPU 優先度で塞がっていた分だけ再キューが積み上がった。対象外の形式でも `METADATA_ONLY` の 1 ユニットで完了して状態行は書かれるので、永久再キューではない。

### A-2. 写真プレビューのトリガが 1 asset あたり 2.9 回、うち再エンコードは 0 だが writer 書き込みは毎回

**実測**: `photo preview worker cached a preview` 1,481 件 / 515 asset。アップロード中の 20 分に 964 件、
その後 photo_index の 128 件バッチが完了するごとに 127〜128 件 (16:40 / 17:00 / 17:40 / 18:00)。
`skipped lagged events` WARN **49 件** — 515 ファイルのアップロードで broadcast (容量 1024、
[`main.rs:563`](../../../../apps/backend-rs/src/main.rs#L563)) がこのワーカーに対して溢れた。

- 再エンコードは [`preview.rs:992-1030`](../../../../apps/backend-rs/src/api/photos/preview.rs#L992-L1030) の
  `fresh_cached` + `lock_derivative` で回避されている (mtime 比較)。**重い処理は 1 回**。
- ただしトリガ 1 回ごとに [`photo_preview_worker.rs:68-131`](../../../../apps/backend-rs/src/workers/photo_preview_worker.rs#L68-L131) で
  `get_asset` ×2、`mark_asset_derivative_status("generating")` と `("ready")` の **writer 書き込み 2 回**、
  broadcast 2 回、設定ロード 3 回 (下の B-1) が起きる。キャッシュが新しいかを見る前に "generating" を書いている。
- `FileCreated` / `FileModified` / `Renamed` はメディア種別を見ずに 4 本のセマフォを取り、
  [`:173`](../../../../apps/backend-rs/src/workers/photo_preview_worker.rs#L173) で **permit を持ったまま 3 秒 sleep** する
  (`FILE_EVENT_ASSET_LOOKUP_DELAY`)。テキストファイルの作成でも 1 本を 3 秒塞ぐので、処理能力は全イベント種で
  約 1.3 件/秒。上の lag はこれが原因。

### A-3. メディア 1 ファイルに exiftool / ffprobe が 2〜3 回起動する

- [`media_metadata_event_worker.rs:12`](../../../../apps/backend-rs/src/workers/media_metadata_event_worker.rs#L12) と
  [`photo_event_worker.rs:17`](../../../../apps/backend-rs/src/workers/photo_event_worker.rs#L17) が**同じ 2 秒**で
  同じ FsEvent をデバウンスし、両方が [`ensure_media_metadata`](../../../../apps/backend-rs/src/stores/media_metadata.rs#L607) を呼ぶ。
  freshness 判定と upsert の間にロックが無いので、両タイマが同時に発火すると両方が「無い」と見て両方がプローブを走らせる
  (20 秒予算の exiftool / ffprobe)。
- サムネイル生成は向きを取るためにもう 1 回 exiftool を起動する
  ([`files.rs:1620`](../../../../apps/backend-rs/src/api/files.rs#L1620) → [`exif_orientation.rs:11-13`](../../../../apps/backend-rs/src/common/exif_orientation.rs#L11-L13))。
  `media_metadata.orientation` に同じ値が既にある。
- exiftool は Perl で、コールドスタート約 150〜300 ms CPU。1 万枚の取り込みで 2〜3 万プロセス ≈ 1〜2 CPU 時間。

### A-4. 起動ごと・設定保存ごとに全 AI モデルを読み込んでベンチマークする

[`api/mod.rs:271`](../../../../apps/backend-rs/src/api/mod.rs#L271) と [`api/config.rs:554`](../../../../apps/backend-rs/src/api/config.rs#L554) が
`spawn_startup_benchmarks` を呼び、[`startup_benchmarks.rs:1595-1670`](../../../../apps/backend-rs/src/ai_chat/startup_benchmarks.rs#L1595-L1670) が
Ollama chat → llama 埋め込み → Yomitoku (`?ensure_loaded=true`、[`:795`](../../../../apps/backend-rs/src/ai_chat/startup_benchmarks.rs#L795)) → 顔 / CLIP →
アップスケール → whisper を順に実行する。無効化する設定は無い (`grep startup_bench` が config.rs / async-setup.sh で 0 件)。

Python ワーカーの遅延ロード設計 (下の「問題なし」) がこれで無効化される。読み込んだモデルは 120 秒でアンロードされ、
600 秒でプロセス自体が再起動するので、**起動のたびに GPU / ディスクを数十秒〜数分使って捨てる**。

**追記 (2026-09-19 21:40 実測、修正中に判明)**: ベンチマークは AI ワーカーへ `state.internal_token` (backend 用) を送っていたが、
ワーカーが検査するのは `FS_AI_INTERNAL_API_TOKEN`。2 本が異なる dev では `GET /api/ai/status?ensure_loaded=true` が **403** になり、
`wait_for_ai_worker_ready` (上限 900 秒) が yomitoku・face の 2 項目で合計 30 分ポーリングしていた。つまり鎖は事実上完了せず、
ダッシュボードの数値も揃わないまま、起動のたびに Ollama チャットと埋め込みのベンチマークだけが走っていた。

### A-5. 起動時の写真フルスキャンが全 asset を upsert し、A-2 のトリガを全件に撒く

[`api/mod.rs:274`](../../../../apps/backend-rs/src/api/mod.rs#L274) → [`assets.rs:508`](../../../../apps/backend-rs/src/api/photos/assets.rs#L508) `run_photo_index_scan` は
ino 1 から全ツリーを歩き、全メディア inode で `upsert_asset` (writer) → `get_asset` → `AssetChanged("index_scan")` を出す。
`should_generate_preview("index_scan")` は true なので、変わっていない asset にも A-2 の 1 トリガ分のコストが乗る。
10 万枚なら起動直後の数分に writer トランザクション約 30 万本。RAG 側には指紋比較 (`list_rag_stale_inos`) があるが、写真側には無い。

**追記 (2026-09-19 21:05 実測、修正中に判明)**: 影響は書き込みだけではない。`upsert_asset` が `photo_index_status` を
`"metadata"` に戻し、続く `queue_photo_index` が**全 asset の face / CLIP タスクを再投入**する。
再起動直後の journal は `photo index scan complete indexed=515 queued=515`、キューは photo_index の親 128 waiting +
子 128 running + 388 pending。つまり**再起動のたびにライブラリ全体の顔検出と CLIP 埋め込みを GPU でやり直していた**。

### A-6. Python AI ワーカーへ 12 MP の原本を送り、face と clip の 2 プロセスがそれぞれフル解像度でデコードする

- [`photo_index_worker.rs:749-770`](../../../../apps/backend-rs/src/workers/photo_index_worker.rs#L749-L770): heic 等だけ 256px サムネに落とし、
  jpg / png は `tokio::fs::read` で**原本**を送る (バッチ 12 枚 / 48 MiB)。RAG 側は 1.5 MP に縮小して送っているので、方針が割れている。
- [`face_worker.py:739-750`](../../../../apps/ai-worker/face_worker.py#L739-L750) `Image.open` → `exif_transpose` (コピー) → `convert("RGB")` (コピー)、
  さらに [`:540`](../../../../apps/ai-worker/face_worker.py#L540) で再度 `convert("RGB")`、[`:587-590`](../../../../apps/ai-worker/face_worker.py#L587-L590) で
  3 回目の convert と負ストライドの BGR ビュー (insightface 側でコピー)。`Image.draft` (JPEG の DCT 縮小デコード) 不使用。
  CLIP の入力は 224px、insightface の det_size は 640。
- 1 枚 12 MP で RGB 36 MB × 5〜7 コピー × 2 プロセス。12 枚バッチでプロセスあたり約 430 MB が同時に居る。
- [`face_worker.py:741-745`](../../../../apps/ai-worker/face_worker.py#L741-L745) は毎画像 `register_heif_opener()` を再実行する (main.py で既に登録済み)。

### A-7. モデルをアンロードするたびに**他プロセスのモデルも含めて**ページキャッシュを捨てる

[`ai_worker_common.py:286-312`](../../../../apps/ai-worker/ai_worker_common.py#L286-L312) `drop_model_file_cache` は HF hub / insightface / yomitoku の
キャッシュディレクトリ全体を `os.walk` して全ファイルに `POSIX_FADV_DONTNEED` を打つ。3 プロセス (yomitoku / face / clip) は HOME を共有するので、
face が 120 秒でアイドルアウトすると CLIP と Yomitoku の重みもディスクから読み直しになる。face と embedding が同時に期限切れになると 2 回走る。

---

## B. アイドル時・イベント時の固定費

CPU 実測はほぼ 0 なので**今は害が無い**。ただし writer ロック (remaining.md 4) を取る種類のものは、FUSE 書き込みと競合する。

### B-1. `ConfigStore::load()` が呼ばれるたびに SQLite 接続を開いて全行を読む

[`config_store.rs:13-17, 45-47`](../../../../apps/backend-rs/src/stores/config_store.rs#L13-L47)。呼び出し 17 箇所。ホットなもの:
photo_index_worker のループ先頭 ([`:1298`](../../../../apps/backend-rs/src/workers/photo_index_worker.rs#L1298)、アイドル時 2 秒ごと) と
タスクごと ([`:1006`](../../../../apps/backend-rs/src/workers/photo_index_worker.rs#L1006))、photo_event_worker のイベントごと 2 回、
プレビューのトリガごと 3 回 (A-2)、RAG 検索のクエリごと ([`rag_search.rs:1473-1481`](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1473-L1481))、
チャットの GPU スロット待ち 500 ms ごと ([`runtime.rs:814, 908-931`](../../../../apps/backend-rs/src/ai_chat/runtime.rs#L908-L931))。書き手はこのプロセスだけ。

### B-2. タスク claim のポーリング — wakeup 機構が無い

| ループ | 場所 | 周期 | アイドル 1 tick の費用 |
| --- | --- | --- | --- |
| photo_index_worker 本体 | [`photo_index_worker.rs:1297-1667`](../../../../apps/backend-rs/src/workers/photo_index_worker.rs#L1297-L1667) | 2 秒 | 設定ロード 1 + `claim()` **writer txn 3** |
| API の claim 長ポーリング | [`api/tasks.rs:62, 94`](../../../../apps/backend-rs/src/api/tasks.rs#L62) | 250 ms × ≤20 秒 | `claim()` writer txn 1 (= 80 本 / 20 秒) |
| RAG ワーカーのスロット待ち | [`rag_index_worker/mod.rs:912-938`](../../../../apps/backend-rs/src/workers/rag_index_worker/mod.rs#L912-L938) | 2 秒 | HTTP 1 → writer txn 1 |
| チャット `wait_for_gpu_slots` | [`runtime.rs:920-931`](../../../../apps/backend-rs/src/ai_chat/runtime.rs#L920-L931) | 500 ms × ≤60 秒 | 設定接続 1 + `group_slot_count` ×2 (writer DELETE+SELECT) |
| rebuild_worker の sweep | [`rebuild_worker.rs:30-34`](../../../../apps/backend-rs/src/workers/rebuild_worker.rs#L30-L34) | 200 ms (全 blob 一巡後 300 秒休み) | reader 1 + **writer 1** (`set_system_param` をページごと) + 64 stat |

`claim()` ([`task_queue_store.rs:93-159`](../../../../apps/backend-rs/src/stores/task_queue_store.rs#L93-L159)) は `BEGIN IMMEDIATE` + 期限切れ lease の UPDATE 2 本 + SELECT + COMMIT。
`ORDER BY created_at, id` は `idx_task_queue_claim(status, queue, available_at, created_at)` の順と合わないため
`USE TEMP B-TREE FOR ORDER BY` になる (DDL で EXPLAIN 済み)。1 トランザクションに 1 行しか claim しないので、
photo の `batch_limit` 128 = 128 回のソート + 128 writer txn。`api/tasks.rs:59-61` のコメント自身が `Notify` で避けられると認めている。

rebuild_worker は `sync_mirrors` が「pool が 2 つ未満なら何もしない」なのに、pool が 1 つでも全 blob を歩き続ける
(100 万 blob なら 52 分歩いて 5 分休む)。

### B-3. FsEvent の fan-out — 受け手 7 本以上がそれぞれ同じ inode を引き直す

`FileCreated` 1 件に対して rag_event / media_metadata_event / photo_event / thumbnail / rebuild / collab watcher / preview の
各ワーカーが独立に `get_inode` (W-1 の 3 クエリ) を呼び、`get_full_path` 2 回、audit INSERT 2 回が実作業の前に起きる。
thumbnail / preview / rebuild の 3 本は recv ループ内でブロッキング処理をする (coalescing なし)。

### B-4. FUSE の全操作が INFO の span-close 行を 1 行ずつ stderr に書く

[`fuse.rs:9-`](../../../../apps/backend-rs/src/vfs/fuse.rs#L9) の全メソッドが `#[instrument]` (既定 INFO)、
[`logging.rs:64-69`](../../../../apps/backend-rs/src/common/logging.rs#L64-L69) が `FmtSpan::CLOSE` + 既定 INFO。`RUST_LOG` はどこにも設定されていない。
実測: journal に `getattr{ino=1}: fs::vfs::fuse: close time.busy=73.4µs time.idle=3.37µs` の形式で 1 操作 1 行
(dev はマウントをほぼ使っていないので 19 行のみ)。1 GB のコピーで `read` + `write` 約 16,000 行、`find` 10 万ファイルで 20 万行以上が、
fuser の単一ディスパッチスレッド上で整形 + `write(2)` される。

---

## C. メモリ

### C-1. 解放済みヒープ約 470 MB が OS に返っていない (glibc arena)

**実測** (PID 333646、inodes 518 行、`metadata.db` 12.7 MB):

| | |
| --- | --- |
| RssAnon | 773 MB |
| うち 64 MB 境界に揃った匿名領域 25 個 | **709 MB (92%)** = glibc malloc の per-thread arena |
| Referenced (最近触ったページ) | 298 MB |
| スレッド数 | 15 (arena 25 > スレッド 15 → 終了した blocking スレッドの arena が残っている) |

`MALLOC_ARENA_MAX=2` は [`async-setup.sh:407, 1901`](../../../../async-setup.sh#L1901) で **ai-worker.env にだけ**設定されている。
backend には無く、jemalloc / mimalloc も不採用、`malloc_trim` 呼び出しも 0。画像デコード (24 MP で RGB 72 MB) が
blocking スレッドで走り、スレッドが 10 秒で終了しても arena のヒープは残る。VmHWM 1.07 GB、cgroup peak 4.7 GB。

### C-2. 一時的な大きい確保

- サムネイル: [`files.rs:298, 1607-1608`](../../../../apps/backend-rs/src/api/files.rs#L1607-L1608) 256px 出力のために原寸をフルデコード
  (EXIF 内蔵サムネや縮小デコードは使わない)。RAG 側 [`units.rs:75-84, 436`](../../../../apps/backend-rs/src/workers/rag_index_worker/units.rs#L436) も同じ上に
  `image_bytes.clone()` を直後に上書きしている。
- whisper-server 経路: [`whisper.rs:373-378`](../../../../apps/backend-rs/src/workers/rag_index_worker/whisper.rs#L373-L378) 16 kHz WAV を丸ごと読んで multipart に載せる (2 時間の録音 ≈ 230 MB)。
- RAG 検索のスコアリング: [`rag_search.rs:1092-1094`](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1092-L1094) がヒット × variant ごとに
  `lexical_score` ([`:1601`](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1601)) と `determine_match_reason` ([`:1545`](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1545)) で
  payload 13 フィールド (最大 12,000 字 ×3) を小文字化・連結し直す。候補 800 × variant 4 で約 250 MB の一時確保 / 検索。spawn_blocking 上なのでランタイムは止めない。
- チャット: [`runtime.rs:104-116`](../../../../apps/backend-rs/src/ai_chat/runtime.rs#L104-L116) がステップごとに全メッセージ履歴 (添付の base64 画像込み) を
  `json!` に clone してから `trace_enabled()` を判定する。トレースは既定 off なので純粋な無駄。

---

## D. アルゴリズム的な N+1

- **RAG 検索の人名展開**: [`rag_search.rs:1413-1428`](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1413-L1428) が全人物について
  `photo_person_has_visible_assets` ([`:1483`](../../../../apps/backend-rs/src/ai_chat/rag_search.rs#L1483)、`list_assets` + `get_inode` ≤24) を**名前が一致するか見る前に**呼ぶ。
  人物 200 人なら誰にも触れないクエリでも最大約 5,000 読み取り × query 数。
- **ディレクトリ rename / ACL 変更**: [`rag_event_worker.rs:229-261, 180-182`](../../../../apps/backend-rs/src/workers/rag_event_worker.rs#L229-L261) が
  子孫を `readdir` + `get_inode` で歩き、ファイルごとに `get_inode` + `get_full_path` + writer txn の `rag_repath` タスクを積む
  (上限 `REPATH_SUBTREE_LIMIT` 20,000)。2 万ファイルの `mv` = 読み取り 6 万 + writer txn 2 万 + Qdrant `set_payload` 2 万。
  `inode_paths` に path 前置一致で子孫を出す方法があるのに使っていない。
- **`list_files` ツール** (チャット): [`fs_helpers.rs:824-861`](../../../../apps/backend-rs/src/ai_chat/fs_helpers.rs#L824-L861) が全子要素で `get_full_path` を呼んだ後に
  [`tools.rs:301-308`](../../../../apps/backend-rs/src/ai_chat/tools.rs#L301-L308) で `take(max_entries ≤ 200)` する。5,000 件のディレクトリで 5,000 クエリ / 出力 200 行。
- **RAG インデックス 1 ファイルの HTTP 往復 12〜18 回**: `resolve_virtual_metadata` 2〜3 回、`log_index_event` 6〜8 回 (それぞれ `POST /logs` → writer INSERT 1 本)、
  `push_summary_event` 3 回。`analyze_image_with_ollama` は呼ばれるたびに `/api/show` を叩く
  ([`ollama.rs:288`](../../../../apps/backend-rs/src/workers/rag_index_worker/ollama.rs#L288))。`select_caption_model` がバッチ開始時に既に確認している。
  チャットも 1 ステップごとに `/api/show` ([`ai_chat/ollama.rs:316`](../../../../apps/backend-rs/src/ai_chat/ollama.rs#L316)、最大 40 ステップ / ターン)。

---

## E. ビルド・依存・デプロイ

- **`[profile.release]` が無い** ([`Cargo.toml`](../../../../apps/backend-rs/Cargo.toml) は `[package]` と `[dependencies]` のみ)。
  lto なし / codegen-units 16 / strip なし。4 バイナリがそれぞれ lib 全体 + bundled SQLite + rav1e + openssl を静的リンクする。
- **`image` が既定 feature のまま** ([`:38`](../../../../apps/backend-rs/Cargo.toml#L38)、`default-features = false` 無し) → AV1 エンコーダ `rav1e` / `ravif` / `exr` / `gif` / `qoi` / `rayon` を
  コンパイルしている。`src` に AVIF エンコードも OpenEXR も 0 件。rav1e はエコシステムで最も遅いクレートの 1 つ。
- **TLS スタックが 2 本**: reqwest は rustls、[`ldap3 = "0.11.5"`](../../../../apps/backend-rs/Cargo.toml#L58) が既定で native-tls → openssl。
  CI の `apt-get install libssl-dev pkg-config` ([`ci.yml:36-41`](../../../../.github/workflows/ci.yml#L36-L41)) はこれだけのために在る。
- **未使用の直接依存 3 つ**: `rayon` / `dotenvy` / `humantime` ([`:20, 25, 56`](../../../../apps/backend-rs/Cargo.toml#L20))、`src` での参照 0 件。
- **重複バージョン**: `hashbrown` ×4、`rand` ×3 (Cargo.toml は 0.8、木は 0.9 / 0.10)、`getrandom` ×3、`bzip2` ×2 (0.4 指定、zip は 0.6)、`sha1` / `hmac` ×2 ほか。Cargo.lock 503 パッケージ。
- **`pnpm build` に変更ゲートが無い** ([`async-setup.sh:2058-2068`](../../../../async-setup.sh#L2058-L2068))。venv (`:2083-2107`) や dev の pnpm install (`:3275`) はハッシュで
  スキップするのに、本番のフロントビルドは毎回 tsc + Rollup を回し、`vite.config.ts` に `build` ブロックが無いので
  `public/` **452 MB** (emulatorjs 296 MB ほか) を毎回 `dist/` にコピーする。
- **毎ビルドで react + react-dom + lucide-react 全量 (1,500 アイコン) を入れ子ビルド** ([`vite.config.ts:66-151`](../../../../apps/frontend-web/vite.config.ts#L66-L151))。
  出力 `dist/libs/tsx-preview/lucide-react.js` 605 KB を `.tsx` プレビューの iframe が毎回読む。入力はライブラリのバージョンでしか変わらない。
- **import 0 件の npm 依存 9 つ** ([`package.json`](../../../../apps/frontend-web/package.json)): `@cornerstonejs/core` / `tools` / `dicom-image-loader`、`dicom-parser`
  (DICOM は `dwv`)、`@ruffle-rs/ruffle` 30 MB (`/libs/ruffle` をベンダリング済み)、`v86` 18 MB、`webaudiofont`、`chiptune3`、`@emulatorjs/cores`。
  合計約 68 MB を CI とセットアップの `pnpm install` が毎回入れる。`@types/three` は dependencies に居る。
- 同目的ライブラリの重複 (小): `jszip` と `fflate`、`midi-file` と `@tonejs/midi`、`uuid` と `crypto.randomUUID`。
- CI: `cargo build` → `cargo test --lib` → `cargo clippy` の 3 回コンパイル (rust-cache で吸収されるので小)。

---

## 調べて問題なしと判断したもの (再監査で蒸し返さないため)

**バックエンド**
- ファイル配信は全部ストリーミング (`ReaderStream` + `Body::from_stream`: files.rs / webdav.rs / shares.rs)。Range は seek + take。
- 正規表現は全部 `OnceLock` (11 箇所を確認)。HTTP クライアントは共有 (`state.ai_client`、`BackendClient`、`QdrantClient`、OIDC は `OnceLock`)。
  例外は `system.rs:228, 283` の office 状態確認 (呼び出し頻度が低い)。
- インデックス 29 本は妥当。`dir_entries` は `(parent_ino, name)` PK + `child_ino`、`inode_paths` は path PK + ino、`acls` / `xattrs` / `inode_visibility` は ino 先頭の複合 PK。
  `task_queue` の claim だけ上の B-2。
- `prepare_cached` 28 / `prepare` 62 — `prepare` の大半はコールドパスかテスト。
- `check_visible` ([`api/util.rs:191`](../../../../apps/backend-rs/src/api/util.rs#L191)) はメモリ内判定で、DB を叩くのは非可視ディレクトリの ghost traversal だけ (子 1 件 1 クエリ、有界)。
- `readdir` は opendir ごとのスナップショット + offset。`get_children_metadata` は `IN (...)` で一括ロード。
- VFS 書き込みは inode 更新をハンドルごと 1 秒に 1 回に抑え、監査は 65,536 深のキュー → 専用スレッドで ≤512 行 / txn。
- タスクキューは `BEGIN IMMEDIATE` で busy-retry の嵐を避け、子タスク fan-out は冪等。
- RAG: 埋め込みは 1 ファイル 1 回の `embed_texts`、Qdrant は 1 ファイル 1 `PUT points`、ACL 事前フィルタは Qdrant 側、スコアリングは spawn_blocking。
- ffmpeg は duration を 1 回だけ probe し `-progress pipe:1` を行単位で読む。media_jobs の優先度ヒープは O(log n)。whisper_service は multipart をチャンクで temp file に流す。
- audit_logs は 365 日保持 + 1 時間ごと prune。`derivative_locks` / `inflight_inodes` / 変換ジョブ表は上限つき。無限に育つ static マップは見つからなかった。
- 起動: DB open + migration 以外は全部 `tokio::spawn`。FUSE マウントは API の readiness を待たない。
- SQLite PRAGMA: WAL / `synchronous=NORMAL` / `busy_timeout` 5000 / `foreign_keys` ON。`cache_size` は既定 (2 MB)、`mmap_size` 未設定 (DB 12.7 MB の今は無関係)。
- `cache/` 9.0 GB は Ollama モデル (gemma4 e4b) で、派生物ではない。

**Python AI ワーカー**
- モデルは設定シグネチャごとに 1 回ロード、`.to(device)` + `.eval()` 1 回、`inference_mode` 使用、CUDA cc ≥ 7 で fp16 (Pascal は fp32 のまま、正しい)。
- CLIP は本当にバッチ (1 テンソル 1 `get_image_features`)、上限 16。顔検出は insightface にバッチ API が無いので枚単位 (正しい)。
- EXIF は 1 回だけ適用。multipart が既定で base64 は 415 時のフォールバック。単一 uvicorn + `asyncio.to_thread`、GPU 直列化は意図どおり。
- 重い import は関数内。遅延ロードは正しい設計 — それを壊しているのが上の A-4。

**フロント**
- FileGrid / FileList は自前 windowing (`utils/windowing.ts`) + `React.memo`、選択判定は Set。写真は `InfiniteScrollSentinel` + `PhotoThumbnails` の IntersectionObserver。
- 変換 / アップスケールのポーリング (1 秒) は active job が 0 なら止まる。fs / tasks / photos / logs は SSE。
  残るポーリングは Dashboard の `pages` / `shares` 30 秒と service status 15 秒だけ (軽い)。
- `URL.createObjectURL` 18 / `revokeObjectURL` 24、`new EventSource` 7 に対し close あり。
- コード分割は remaining.md の判断どおり健全 (React.lazy 146 箇所)。`chunkSizeWarningLimit` は上げていない (問題を隠していない)。
- Context の inline `value={{}}` は 5 プロバイダあるが、購読は各 5〜6 ファイルで、更新頻度は低い。

---

## 監査の抜け (次に見るなら)

レート制限で API ハンドラ / ストア層とフロント実行時の詳細監査が途中終了した。上に書いた範囲は自分で要点だけ確認した結果で、
次の 2 つは未確認: (1) `api/shares.rs` 4,186 行の共有一覧・共有配下一覧の per-item クエリ、(2) フロントの高頻度 state 更新
(scroll / progress) の throttle。
