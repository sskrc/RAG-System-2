# 画像検索の現状 — なぜ写真が見つけにくいか (2026-09-20)

調査だけ。直し方は [image-search-unified-2026-09-20.md](../../plan/done/image-search-unified-2026-09-20.md)。

**ここに書いた状態は、2026-09-20〜21 の画像検索の統合で直した** (記録は [image-search-unified-2026-09-20.md](../../prs/image-search-unified-2026-09-20.md))。
4 の 1〜3・6・7 は直った。4 の 4 (タグ / ラベルが無い) は 09-21 にラベルを入れて、誤りが多いので撤去した。
2026-09-28 の時点で残っていた 2 つは監査に移した: 2 の「類似検出を OFF にするとベクトルが作られない」の静止画の分は PA-305、
4 の 5 (人物名のクエリに `face=<key>` を足す) は PA-309 ([project-audit-2026-09-25.md](../open/project-audit-2026-09-25.md))。

## 調べたこと

「既存のアーキテクチャだと画像を探すのが大変」の原因を、索引側 (1 枚の画像から何を作ってどこに置くか) と
検索側 (ユーザーとチャットエージェントが使える入口) の両方でコードから確認した。行番号は 2026-09-20 時点。

## 1. 1 枚の JPEG に独立した索引が 2 本走り、置き場所を共有しない

| | `rag_index` 系 | `photo_index` 系 |
| --- | --- | --- |
| 起点 | `rag_event_worker.rs:404` (`enqueue_rag_index_for_ino`) | `photo_event_worker.rs:344,386` + 起動時スキャン `api/photos/assets.rs:508` |
| worker | `workers/rag_index_worker/` (11 ファイル) | `workers/photo_index_worker.rs` → ai-worker `POST /api/ai/photo/analyze` |
| 作るもの | ビジョンキャプション、OCR テキスト | CLIP 画像ベクトル、64bit pHash、顔 (bbox + 埋め込み) |
| 置き場所 | Qdrant `rag_units_v3` (+ OCR レイアウトは `media_transcriptions`) | SQLite `photo_assets` / `photo_asset_faces` |
| 検索面 | チャット `search_rag` / `photo_search`、`POST /photos/semantic-search` | SQL フィルタ (人物・カメラ・場所・日時・地図)、類似グループ |

2 本が交わるのは検索時の 1 か所だけ。`semantic-search` が RAG の file uuid 列を `photo_store` の行と突き合わせる
(`api/photos/assets.rs:357-411`)。

## 2. 信号表

| 信号 | 作る場所 | 置き場所 | 検索できる経路 | UI |
| --- | --- | --- | --- | --- |
| キャプション (VLM) | `rag_index_worker/ollama.rs:450` `analyze_image`。プロンプトは `:328-339` (全体説明 / 可視テキスト / 物体 / 検索キーワード 5〜10 個)。EXIF・地名はプロンプトの文脈として渡す (`:185-222`) | **Qdrant payload のみ** (`unit_type=image_caption`, `caption_text`; `units.rs:615-660`)。静止画は `media_frame_captions` に**書かない** (`persist_frame_captions` の呼び出しは動画分岐 `ingestion.rs:1167,1226` だけ) | bge-m3 dense + 部分一致 lexical | チャット、PhotoExplorer「AI検索」、ファイルの AI 索引パネル |
| OCR (Yomitoku) | `rag_index_worker/ocr.rs:41,111` | Qdrant (`unit_type=image_ocr`, 1600 字 × 最大 3) + レイアウト JSON は `media_transcriptions` (`ocr.rs:79-86`) | 同上。`media_transcriptions` はプレビュー表示専用で検索しない | 同上 + OCR 領域オーバーレイ |
| CLIP 画像ベクトル | ai-worker `face_worker.py:521-580` (`openai/clip-vit-base-patch32`, L2 正規化, `get_image_features` のみ)。`photo_index_worker.rs:1166` の子タスク `tasks:clip` | SQLite BLOB `photo_assets.image_embedding` (+ `image_embedding_model`) | **類似重複の確認ゲートのみ** (`photo_store/similarity.rs:412-520`)。テキスト→画像・画像→画像の検索経路は無い | 類似タブ |
| pHash | 同じ子タスク | `photo_assets.perceptual_hash` (索引あり) | Hamming ゲート | 類似タブ |
| 顔 | InsightFace `buffalo_l` (`face_worker.py:582-622`) | `photo_asset_faces`。クラスタは `photo_face_clusters` (全走査で cosine 0.55, `faces.rs:624-682`) | `person_ids` / `cluster_ids` フィルタ | 人物タブ |
| 人物名 | 手動 (`POST /photos/face-clusters/:id/person`) | `photo_people`, `photo_person_clusters` | (a) SQL フィルタ、(b) `resolve_people_from_query` の部分一致 (`api/photos/assets.rs:633-655`)、(c) `expand_photo_people_query` がクエリ文字列に `face=<key>` を**足す** (`rag_search.rs:1413-1484`)。索引側にその文字列を含む unit は無い | 人物タブ、検索欄、チャット |
| EXIF | exiftool → `media_metadata` (`stores/media_metadata.rs:753-800`) | `captured_at` (UTC 秒), `gps_*`, `camera_*`, `lens_model`, 露出系 | SQL `LIKE` / 範囲 | フィルタバー |
| 逆ジオ | Nominatim `zoom=18` (`api/photos/places.rs:548-586`) | `photo_geocode_cache(place_label, full_address, postal_code)` | `LIKE` | 場所タブ |
| タグ / ラベル | **無い** (`0001_init.sql` に tag / label / keyword の表は無い) | — | — | — |
| ファイル名 / パス | `build_path_only_unit` (`units.rs:341-371`) | Qdrant `unit_type=metadata` | dense + lexical | — |

## 3. 検索の入口 (全部)

### チャットツール (`ai_chat/schema.rs`)

| ツール | 実体 | 見る範囲 |
| --- | --- | --- |
| `search_rag` | `rag_search.rs:14` | Qdrant 全 modality。媒体フィルタ無し |
| `photo_search` | `tools.rs:1466-1650` | `rag_search_photo_files` (dense) ∩ `list_assets` SQL。`q = None` にして LIKE 側は使わない (`tools.rs:1540`) |
| `media_search` | `tools.rs:1367` | `media_metadata` SQL のみ。内容の質問は拒否して `search_rag` に誘導 (`:1378`) |
| `search_files` / `grep_files` | `fs_helpers.rs:1106` / `grep_tool.rs:29` | ファイル名・パス / 本文 regex |

CLIP に届くツールは無い。

### HTTP (`api/mod.rs:398-552`)

| エンドポイント | 自由文 | 対象 |
| --- | --- | --- |
| `POST /photos/assets` | `q` | `LIKE` 8 列: `filename, virtual_path, place_label, full_address, postal_code, camera_make, camera_model, lens_model` (`photo_store/assets.rs:540-549`)。**キャプション・OCR には届かない** |
| `POST /photos/semantic-search` | `query` | `rag_search_photo_uuids` を `limit*3` で過剰取得 → Rust で写真以外を捨てる → camera/place/date/gps/people を Rust で照合。`limit` は 1..60、**ページ無し** |
| `POST /media-metadata/search` | `q` | メタデータのみ (`api/media_meta.rs:590-637`) |
| `GET /photos/{cameras,places,people,albums,similarity/groups}` | 無し (cameras だけ `?q=`) | |
| `POST /public/shares/:token/photos/assets` | `q` | 同じ LIKE。共有に semantic-search は無い |

### フロント

- `PhotoExplorer.tsx` 検索タブ: テキスト欄 1 つ + **「AI検索」トグル** (`PhotoFilterBar.tsx:149-181`)。
  off → `/assets` LIKE を 200 件ページング。on → `/semantic-search` を 30 件固定で `setHasMoreAssets(false)`
  (`PhotoExplorer.tsx:277-313`, `photoGallery.ts:22`)。payload に場所テキスト (`place` / `places`) を載せていない (API は受ける)。
- `FileExplorer.tsx:373,1904`: 読み込み済みディレクトリ一覧の**クライアント側名前フィルタ**。サーバーに行かない。
- 全体検索バー / コマンドパレットは無い。

## 4. 見つけにくい理由 (事実の整理)

1. **テキスト検索の面が 2 つあって排他。** LIKE 8 列 (名前・場所・カメラ) と Qdrant (キャプション・OCR) は別の入口で、
   片方に入れた語は他方に届かない。ユーザーがトグルで選ぶ。AI 側は 30 件で打ち止め。
2. **CLIP ベクトルは全写真に作っているのに検索に使っていない。** 読むのは `refresh_similarity_for_asset` だけ。
   ai-worker は `CLIPModel` を読み込んでおり `get_text_features` は同じモデルにあるが呼んでいない
   (`grep get_text_features apps/ai-worker` = 0 件)。モデルは英語 CLIP なので、そのまま日本語クエリは通らない。
   `photo_similarity_detection_enabled` を off にするとベクトル自体が作られない (`photo_index_worker.rs:1166`)。
3. **内容検索はキャプション頼み。** VLM 既定 `llava:7b` は日本語が弱い (remaining.md 8)。「RAG index に使う」行が無ければ
   path-only 索引になり内容検索はゼロ (`ingestion.rs:645-661`)。キャプション本文は Qdrant payload にしか無く RDB に無いので、
   語彙検索に出せず、埋め込みモデルを替える再索引は VLM の再実行込みになる (transcript-data-separation の
   「派生成果物は RDB」から外れている)。
4. **タグ / ラベルが無い。** プロンプトで頼む「検索キーワード」は `caption_text` の自由文に埋もれる。閲覧で絞る軸は人物・場所・日時・カメラだけ。
5. **人物との組み合わせは文字列注入。** `face=<cluster_key>` を埋め込み入力に足しているが、索引側にその文字列は無いのでベクトルを揺らすだけ。
6. **融合が無い。** 信号の組み合わせは事後の AND 交差だけ (`photo_search`, `semantic-search`)。lexical は `contains`
   (`rag_search.rs:1576-1684`) で BM25 / FTS ではない。SQLite は `rusqlite 0.31 bundled` で **FTS5 がコンパイル済み**だが表が無い。
7. **Qdrant に modality フィルタが無い。** payload 索引は `unit_index / uuid / owner_uid / acl_principals` だけ
   (`rag_index_worker/qdrant.rs:190-200`)。写真検索は 3 倍取って捨てる。`score_threshold` も無い (remaining.md 8)。

## 5. 規模と手段の事実

- CLIP の比較は Rust のループ cosine (`similarity.rs:395-411`)。候補は SQL で `±3600 s` に絞ってから (`:470`)。ANN 無し。
- Qdrant は `docker.io/qdrant/qdrant:latest` (`async-setup.sh:192`)、検索は `points/query` を使用 (`rag_search.rs:906`)。
  Query API (prefetch / fusion / offset) は使える。
- ai-worker は `transformers==5.17.0` (`requirements.lock:67`)。SigLIP 2 系は追加依存無しで載る。
- 設定 `PHOTO_IMAGE_EMBEDDING_MODEL` は `async-setup.sh:360` の `settings_table` に宛先 `ca` (コンテナ + ai-worker.env) で登録済み。
  ai-worker が env 経由で `str_config` で読むだけで (`face_worker.py:424`)、backend の Rust 側は読まず、
  `GET /ai/worker-config` の応答 3 キー (`api/config.rs:240-245`) にも無い。AI ノードは backend に問い合わせない (`ai_worker_common.py:196-199`)。
- ai-worker のモデル読み込みは `CLIPModel` / `CLIPProcessor` 固定 (`face_worker.py:432,454-455`)。`AutoModel` は使っていない。
- `search_assets` は可視ページが埋まるまで DB を舐め直す (`MAX_SCAN_ROWS = 10_000`, `api/photos/assets.rs:180-215`)。`list_assets` は 500 件上限。

## 6. 他の実装 (一次ソース)

| | 内容検索の主経路 | 補助 |
| --- | --- | --- |
| Immich | **CLIP テキスト→画像** (PostgreSQL + VectorChord)。非英語は `nllb-clip-{base,large}-siglip__{v1,mrl}` を推奨、言語混在は `xlm` / `siglip2` 系。モデル変更は Smart Search ジョブを全件再実行 | OCR (画像内文字) も検索対象。顔・場所・EXIF はフィルタ |
| Ente | 端末内 CLIP (magic search) | 顔・位置 |
| PhotoPrism | 分類器のラベル (TensorFlow) | 場所・顔 |

候補モデル:

| モデル | 事実 |
| --- | --- |
| `google/siglip2-base-patch16-256` | 論文「SigLIP 2: **Multilingual** Vision-Language Encoders…」(2025-02)。0.4B。`get_text_features` / `get_image_features` あり。transformers ネイティブ |
| `line-corporation/clip-japanese-base` | 日本語特化 CLIP、Apache-2.0。`trust_remote_code=True` が要る。STAIR Captions recall@1 0.30 |
| `openai/clip-vit-base-patch32` (現行) | 英語のみ |

出典: https://docs.immich.app/features/searching 、https://arxiv.org/abs/2502.14786 、
https://huggingface.co/google/siglip2-base-patch16-256 、https://huggingface.co/line-corporation/clip-japanese-base

共通点: 自前で写真を持つ実装は全部**テキスト→画像の共同埋め込みを主経路**にし、VLM キャプションを主経路にしていない。
このリポジトリはその逆 (キャプション主・CLIP 未使用) になっている。
