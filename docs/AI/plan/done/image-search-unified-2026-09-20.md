# 画像検索の統合 — 実装計画 (2026-09-20)

調査: [image-search-architecture-2026-09-20.md](../../research/done/image-search-architecture-2026-09-20.md)。
提案 1〜5 (CLIP 主経路 / 多言語モデル / 入口 1 つ / キャプション RDB 化 / ゼロショットラベル) を
実装できる粒度に落としたもの。行番号は 2026-09-20 の作業木。

**段 0〜4・6 は 2026-09-20〜21 に実施した** (記録は [image-search-unified-2026-09-20.md](../../prs/image-search-unified-2026-09-20.md))。
段 5 (ラベル) と 6-B・6-C (似た写真・ラベルチップ) は 2026-09-21 に撤去した ([photo-search-cut-and-feature-removal-2026-09-21.md](photo-search-cut-and-feature-removal-2026-09-21.md))。
2026-09-28 に今のコードと照合して、実装済みの項目にチェックを入れ、計画と違う形で入ったところを「→ 実装:」で注記した。
入っていない部分と段 7 (実機検証) は [image-search-unified-remaining-2026-09-28.md](../open/image-search-unified-remaining-2026-09-28.md) に移した。

| 提案 | 段 |
| --- | --- |
| 1. CLIP 系を内容検索の主経路にする | 段 1 (ai-worker), 段 2 (backend 基盤) |
| 2. 多言語モデルに替える | 段 0 (計測), 段 1-G (既定変更) |
| 3. 入口を 1 つにする | 段 4 (融合検索 API + チャット), 段 6 (UI) |
| 4. キャプションを RDB にも置く | 段 3 |
| 5. ゼロショットラベル | 段 5 |

依存: 段 0 → 段 1 → 段 2 → 段 4 → 段 6 → 段 7。段 3 と段 5 (backend 側) は段 1 以降いつでも並行できる。

## 旧システムからの移行は扱わない (2026-09-20 ユーザー指示)

稼働している当システムは dev (`rag-system-dev`) だけで、その dev も**破棄して作り直す**。したがって本計画では次を一切書かない:

- 既存 DB のマイグレーション。DDL は `0001_init.sql` に直接書く (`db.rs:24-31` のコメントどおり)。`0003_*.sql` は作らない。
- 旧モデルで作った `image_embedding` の再埋め込み、新旧モデル混在の扱い。モデルは段 0 で決めてから構築する。
- 旧エンドポイント (`/photos/semantic-search`) の互換維持・併存期間。置き換えたら同じコミットで消す。
- 旧 Qdrant 点の許容 (`acl_prefilter` の `is_empty` 腕のような「payload キーが無かった頃の点」への配慮)。
- 起動時の「整合」処理は残すが、それは移行ではなく **取りこぼしの補完** (mpsc の `try_send` 満杯、Qdrant の消失) のため。

## 方針

- **テキスト→画像 (CLIP 系) を内容検索の主経路にする。** 画像側ベクトルは `photo_assets.image_embedding` に全写真分ある
  (`stores/photo_store/assets.rs:372-391`)。欠けているのはテキスト側のエンコードと、検索できる置き場所だけ。
  VLM キャプションは補助に降格し、VLM が無い環境でも内容検索が成り立つようにする。
- **多言語モデルに替える。** 日本語クエリを直接エンコードできること。
  **2026-09-20 に dev の実写真で計測し `google/siglip2-base-patch16-256` (768 次元) に決定**した (段 0 参照)。
- **入口は 1 つ。** 1 クエリで CLIP・既存テキスト unit (キャプション/OCR/ファイル名)・語彙検索 (FTS5) を並列に引いて
  RRF で融合 → SQL フィルタで AND → ページング。「AI 検索」トグルは撤去し、チャットの `photo_search` も同じ関数を呼ぶ。
- **派生テキストは RDB にも置く** (transcript-data-separation)。キャプション本文を SQLite に持ち、FTS5 の材料にし、
  埋め込みモデル交換を VLM 再実行から切り離す。
- **語彙検索は FTS5 unicode61 + 文字バイグラム事前分割。** trigram は 2026-09-08 の計測で「東京」が 0 件になり不採用
  (db-redesign-no-legacy)。バイグラムを空白区切りで索引し、クエリもバイグラムのフレーズにすると「東京」「渋谷区」
  「IMG_0001」「EOS」が当たることを 2026-09-20 に SQLite 3.45 で確認した。分割器は `rag_search.rs:1697 tokenize_query`
  が既に CJK バイグラム + ラテン語そのままを実装しているので共有する。
- **外部 OSS は持ち込まない。** Qdrant・ai-worker・SQLite で足りる。

## 設計を動かした事実 (調査後に分かったこと)

| 事実 | 影響 |
| --- | --- |
| ai-worker は `CLIPModel` / `CLIPProcessor` 固定 (`face_worker.py:432,454-455`) | SigLIP 2 には `AutoModel` / `AutoProcessor` が要る。`get_text_features` は両方にある |
| `photo_image_embedding_model` は env のみ (`async-setup.sh:360` が `ca`)。backend は読まず、`worker-config` 応答は 3 キー (`api/config.rs:240-245`) | backend がモデル ID を知るには `b` 宛先を足して Rust 側で読む |
| AI ノードは backend に問い合わせない (`ai_worker_common.py:196-199`)。`docs/setup.md:117` | モデルは全ノードの `[env]` に同じ値を置く。変更は再起動 |
| Qdrant クライアントは worker 内 `pub(super)` (`rag_index_worker/qdrant.rs:19`)、検索側は自前 reqwest でコレクション名を固定 (`rag_search.rs:903`) | 共有クライアントを `common/qdrant.rs` に出し、コレクション名を引数にする |
| `photo_asset_view.id` は `photo_assets.ino` (`0001_init.sql:262`)。asset の鍵は ino | Qdrant point の payload・FTS・ラベル表 (09-21 に撤去) は ino で結ぶ |
| `/photos/assets` は `has_more / next_offset` と `places[]` を既に返す・受ける。`/photos/semantic-search` はページ無し | 統合検索は `PhotoSearchResponse` の形で返し、フロントの `loadMoreAssets` を流用する |
| 公開共有は同じ `SearchPhotosRequest` を別ハンドラで処理 (`shares.rs:2714`)、semantic-search 無し | 統合検索は scope (所有者 / 共有 root) を引数に取る |
| `runtime.rs:507-524` が `photo_search` の `raw` を落とす | 写真カードを出すなら例外リストに足す (本計画では後回し) |
| 稼働系は dev だけで、dev も破棄して作り直す (2026-09-20 指示) | DDL は `0001_init.sql` に直接書く。マイグレーション・互換維持・再埋め込みは書かない (上の節) |
| `check-settings-registry.sh` は Rust / Python の新しい env 名を全部検査 | 新 env は `settings_table` に行を足す。`config_value` 経由のキーは対象外 |
| フロントにコンポーネント描画テストは無い (vitest は node のみ) | 規約テスト (className 未定義禁止 / 色リテラル禁止 / i18n 両言語) を通すのが条件 |

---

## 段 0. 計測 — モデルを決める ✅ (2026-09-20, dev 実写真)

人手の正解セットは作らず、**ラベルなしで答えが出る指標**に替えた: 同じ画像に 42 語の語彙を日英それぞれのプロンプトで当て、
上位ラベルが一致するか。英語専用モデルは日本語を雑音として扱うので一致しない。実写真 80 枚での結果:

| モデル | 次元 | top-1 一致 (日英) | top-3 重なり |
| --- | --- | --- | --- |
| `openai/clip-vit-base-patch32` (旧既定) | 512 | **0.26** | 0.38 |
| `google/siglip2-base-patch16-256` | 768 | **0.58** | 0.56 |
| `line-corporation/clip-japanese-base` | — | 計測不能 | — |

- [x] LY の日本語 CLIP は **transformers 5.17 で動かない** (`trust_remote_code` の `CLYPModel` が
      `all_tied_weights_keys` を持たず `AttributeError`)。transformers を下げる価値は無いので不採用。
- [x] 200 枚での実検索も目視確認 (日本語クエリ 8 本の上位 3 件): SigLIP 2 は 海 3/3・花 3/3・食べ物 3/3・建物 3/3・
      人の顔 2/3。旧 CLIP は 海 1/3・花 1/3・人の顔 0/3・書類 0/3。
- [x] **類似判定のしきい値は変更不要**。pHash で近い実ペア 23 組の cosine は
      旧 CLIP が中央値 0.9789 / 下位 10% 0.9473、SigLIP 2 が中央値 0.9833 / 下位 10% **0.9651**。
      無関係なペアは両モデルとも 0.58 以下。`SIMILARITY_EMBEDDING_CONFIRM_THRESHOLD = 0.960` は SigLIP 2 の方がむしろ余裕がある。
- [x] **ラベルの softmax も既定のままでよい**。`logit_scale = 100` で実写真 48 枚中 45 枚が
      確率 ≥0.15 のラベルを 1 件以上得て、平均 1.44 件/枚 (SigLIP の画像↔テキスト cosine は 0.05〜0.09 と CLIP より桁が小さいが、
      温度をかけた後の分布は使える範囲に収まる)。
- [x] 決定: 既定は `google/siglip2-base-patch16-256`。`PHOTO_IMAGE_EMBEDDING_TRUST_REMOTE_CODE` は false のままでよい。

## 段 1. ai-worker — テキストエンコードと多言語モデル

- [x] **1-A モデル読み込みの汎用化** (`face_worker.py:408-486 _load_embedding_model`): `CLIPModel/CLIPProcessor` →
      `AutoModel/AutoProcessor`。`trust_remote_code` は新 env `PHOTO_IMAGE_EMBEDDING_TRUST_REMOTE_CODE` (既定 false) で制御し、
      `_embedding_signature` (`:292-299`) に加える。dtype / device フォールバックの順序はそのまま。
- [x] **1-B `encode_texts(texts) -> (model_id, vectors)`** を `encode_images` (`:521-580`) の隣に。`processor(text=..., padding="max_length"
      if siglip else True, truncation=True, return_tensors="pt")` → `get_text_features` → L2 正規化。ロック順序は `encode_images`
      と同じ (`_load_embedding_model` を `self.lock` の外で先に呼ぶ)。fp16→fp32 の一度きり再試行も同じ。
- [x] **1-C `POST /api/ai/photo/encode-text`** (`main.py`、`post_photo_analyze` `:464` の隣):
      body `{"texts": [..]}` → `{"model": str, "dimension": int, "vectors": [[f32]]}`。`mode_allows("clip")` で 404、
      `require_internal_token`、`texts` 空 / 64 本超 / 512 文字超は 400。`_INFERENCE_LOCK` は取らず `face_runtime.lock` だけ
      (画像バッチの後ろで最長 1200 s 待たされないため)。`MAX_INFERENCE_BATCH` でチャンク。
- [x] **1-D ゲート** (`face_worker.py:409`): `photo_similarity_detection_enabled` → `or photo_semantic_search_enabled`。
      `DEFAULT_REMOTE_CONFIG` (`ai_worker_common.py:40-48`) に `photo_semantic_search_enabled` (env `PHOTO_SEMANTIC_SEARCH_ENABLED`) を追加。
- [x] **1-E ステータス** [→ 実装: worker は dimension / text_encoder を返すが、backend はまだ読んでいない (コレクションの次元はベクトルの長さで決める)。残りは remaining へ。] (`:712-720`): `image_embedding_model`, `dimension`, `text_encoder: true/false` を出す。backend の起動ベンチ
      (`startup_benchmarks.rs:1195`) が読めるように。
- [x] **1-F 常駐**: `unload_idle` (`:507-514`) は `photo_semantic_search_enabled` のとき埋め込みモデルを対象外にする
      (検索の都度コールドロードを避ける。VRAM ~0.8 GB を常時持つトレードオフ。`/api/ai/unload` 明示呼び出しでは降ろす)。
- [x] **1-G 既定モデルの変更**: `google/siglip2-base-patch16-256` に変更済み (`async-setup.sh`、`ai_worker_common.py`、
      `face_worker.py` ×2、`common/photo_embedding.rs`、`docs/settings-reference.toml` 再生成、`docs/ai-features.md`、`docs/setup.md`)。
- [x] **1-H テスト** [→ 実装: 新しいファイル `tests/test_encode_text_api.py` に書いた。] (`tests/test_photo_analyze_batch.py` を鏡に): `StubVisionRuntime` に `encode_texts` を足し、
      `encode-text` の 200 / 403 / 404 (mode=face) / 400 (空) / チャンク回数を検査。`python -m unittest discover -s tests`。

## 段 2. backend 基盤 — 設定・Qdrant 写真コレクション・公開 worker・整合

- [x] **2-A 設定 2 つ** を `settings_table` に:
      `PHOTO_SEMANTIC_SEARCH_ENABLED|cba|true|写真の意味検索 (CLIP) を有効にするか`、
      `PHOTO_IMAGE_EMBEDDING_TRUST_REMOTE_CODE|ca|false|…`。`PHOTO_IMAGE_EMBEDDING_MODEL` (`:360`) を `ca` → `cba`。
      backend 側は `photo_similarity_detection_enabled` と同じ 14 層 (`config.rs:546,648` / `config_store.rs:110,215` /
      `app_config.rs:22,79` / `api/config.rs:24,318,419` / `AiWorkerConfigResponse` `:240-262` / `bootstrap/setup.rs:67,283,357` /
      `main.rs:239` / `types/config.ts:92,174` / `UnifiedConfigForm.tsx:1086` / ja・en `translation.json:1778`)。
      モデル ID は `common/env.rs` 経由の `env_string("PHOTO_IMAGE_EMBEDDING_MODEL", ...)` 1 か所 (`common/photo_embedding.rs` 新設)。
      `scripts/check-settings-registry.sh` を通す。
- [x] **2-B Qdrant 共有クライアント** [→ 実装: 次元が違うときは起動を止めず、そのジョブをエラーにする。]: `rag_search.rs:897-1000` の `qdrant_query_points / post_qdrant / parse_qdrant_points` を
      `common/qdrant.rs` に移し、コレクション名を引数に。`rag_search.rs` 側は薄いラッパに。`photo_collection_name()`
      (既定 `photo_clip_v1`、env `PHOTO_CLIP_COLLECTION_NAME|cb|photo_clip_v1|…`) を同ファイルに。
      `ensure_photo_collection(size)`: 無ければ作る。既存の `vectors.size` が違えば起動を止め、「コレクションを消して全件索引し直す」と
      メッセージで案内する (自動移行はしない)。payload 索引: `ino integer`, `uuid keyword`, `owner_uid integer`, `acl_principals keyword`, `media_type keyword`。
- [x] **2-C `0001_init.sql` に直接足す** [→ 実装: FTS は `ino UNINDEXED` の列ではなく rowid = ino。`photo_asset_labels` は 09-21 に撤去。起動時の compile_options の検査と db.rs のテストは入っていない (remaining へ)。] (段 3・段 5 の表もここで):
      `photo_assets` に `clip_published_model TEXT` 列 (Qdrant に載せたモデル ID。NULL = 未公開)。表は `media_frame_captions` (`:210-219`) の隣に:
      ```sql
      CREATE TABLE media_image_captions (
          blob_id TEXT PRIMARY KEY REFERENCES blobs(blob_id) ON DELETE CASCADE,
          caption_text TEXT NOT NULL, caption_model TEXT NOT NULL, caption_provider TEXT NOT NULL,
          keywords_json TEXT NOT NULL DEFAULT '[]',
          source_size INTEGER NOT NULL DEFAULT -1, source_mtime INTEGER NOT NULL DEFAULT -1);
      CREATE TABLE photo_asset_labels (
          ino INTEGER NOT NULL, label_key TEXT NOT NULL, score REAL NOT NULL,
          PRIMARY KEY (ino, label_key));
      CREATE INDEX idx_photo_asset_labels_label ON photo_asset_labels(label_key, ino);
      CREATE VIRTUAL TABLE photo_search_fts USING fts5(ino UNINDEXED, grams, tokenize = 'unicode61');
      ```
      FTS5 が有効か `PRAGMA compile_options` を起動時に 1 度検査し、無ければ起動を止める。`db.rs:412` のテストに新表の存在を足す。
- [x] **2-D `photo_search_index_worker`** [→ 実装: ジョブの投入は PhotoEvent の購読と media_meta.rs から。ラベルの計算は撤去。`AttributesChanged` での payload の書き換えは入っていない (監査の PA-65)。] (新規、`photo_similarity_worker.rs` の mpsc 形を写す):
      `enum Job { Clip { ino }, Text { ino }, Delete { ino, file_uuid } }`。`ApiState.photo_search_index_tx`、`api/mod.rs:233-241` の隣で spawn、
      `shares.rs:3838 test_state()` にも channel を足す。
      - `Clip`: `photo_assets.image_embedding / image_embedding_model` を読み、
        point `{id: uuid5("photo-clip:{file_uuid}"), vector, payload {ino, uuid, owner_uid, acl_principals, image_embedding_model, media_type, captured_at}}`
        を upsert (`wait=true`) → `clip_published_model` を書く → 段 5 のラベル計算 → `Text { ino }` を自分に投げる。
        `owner_uid / acl_principals` は rag 側 `resolve_virtual_metadata` ハンドラと同じ計算を関数に切り出して共有。
      - `Text`: 段 3-C の文書再構築。
      - `Delete`: Qdrant を `uuid` フィルタで削除、FTS 行・ラベル行を削除。
      - 投入点: `apply_asset_index_result` (`api/photos/assets.rs:55` の隣、`image_embedding.is_some()` のとき `Clip`)、
        `photo_event_worker.rs:257-284` と `api/photos/assets.rs:571-575` の削除 (`Delete`)、
        `FsEvent::AttributesChanged` (ACL/owner 変更 → payload だけ `set_payload`、rag 側 `mod.rs:468` と同じ)。
- [x] **2-E 整合 (取りこぼしの補完)** [→ 実装: 起動時の整合は入った。`clip_pending` は入っていない (remaining へ)。`tasks:clip` の条件は動画だけ変わり、静止画は元のまま (監査の PA-305)。]: 起動時に `image_embedding IS NOT NULL AND clip_published_model IS NULL` の行を `Clip` ジョブに流す
      (`try_send` 満杯で落ちた分と Qdrant 消失からの復旧)。件数を `/photos/summary` に `clip_pending` として出す。
      `tasks:clip` の起動条件 (`photo_index_worker.rs:1166`) を `similarity_enabled || semantic_search_enabled` に。
- [x] **2-F テキストエンコードのクライアント** [→ 実装: `common/photo_embedding.rs` に置き、タイムアウトは 20 s。LRU キャッシュは入っていない (remaining へ)。]: `PhotoIndexAiClient` (`photo_index_worker.rs:163-177`) に
      `encode_texts(&[String]) -> Result<(String, Vec<Vec<f32>>)>` (10 s)。エンドポイントは `ai_endpoints` の `clip` 行
      (`:1500` と同じ選び方)。`ApiState` に `LruCache<(model, text), Vec<f32>>` 256 件 (ページングの再エンコード回避)。
- [x] **2-G `photo_store::search_by_clip(scope, query_vec, limit) -> Vec<(ino, score)>`** [→ 実装: `search_by_clip` は groups 版の `clip_candidates` (`search_unified.rs`) になった。`search_by_point` は「似た写真」と一緒に撤去。]: Qdrant query に `acl_prefilter`
      (`rag_search.rs:884` を `common` に出して共有。写真コレクションには旧点が無いので `is_empty` 腕は付けない `should` 2 腕の版を使う)。
      `GET /photos/assets/:id/similar?limit=` 用に `search_by_point(scope, file_uuid, limit)` (`query: {"nearest": point_id}`) も。
- [x] **2-H テスト** [→ 実装: `clip_published_model` の遷移と、削除のあとに残骸が 0 件になることのテストは入った。`PhotoVectorIndex` trait は入っていない (remaining へ)。]: `photo_store/mod.rs:379 Fixture` で `clip_published_model` の遷移、`Delete` 後の残骸 0 件。
      Qdrant 無しで通るように upsert/query は trait (`PhotoVectorIndex`) にして、テストは in-memory 実装。

## 段 3. キャプションを RDB に置き、FTS5 を張る

- [x] **3-A 保存経路** (`persist_frame_captions` `units.rs:918-937` を 1:1 で写す):
      worker `persist_image_caption(backend, file_uuid, caption_text, model, provider, warnings)` →
      `POST files/{uuid}/metadata/image-caption` (`api/media_meta.rs:295-324 post_frame_captions` の形、指紋は backend 側で
      `ContentFingerprint::of(&inode)`)。store: `upsert_image_caption / get_fresh_image_caption_by_uuid / delete_stale_image_caption`
      (`media_metadata.rs:348-430` の 3 本と同型)。routes は `api/mod.rs:386-391` の隣に `image-caption` と `image-caption/fresh`。
      失効掃除は `media_metadata_event_worker.rs:143` と `media_metadata.rs:467` の表リストに追加。
- [x] **3-B 再利用**: `build_image_modality` (`ingestion.rs:616-718`) で `select_caption_model` の前に
      `GET .../image-caption/fresh` (204 = 再計算)。一致すれば VLM を呼ばず unit だけ組み直す。
      呼び出し後に `persist_image_caption` (`build_image_units` の caption unit 生成 `units.rs:647-659` の直後)。
      `keywords_json` はプロンプト 4) の「検索キーワード」行を `、`/`,` で割って入れる (無ければ `[]`)。
- [x] **3-C FTS 文書の構築** [→ 実装: 材料には郵便番号・フレームキャプション・チャプターも入った。ラベル名は撤去。人物の命名・統合 (監査の PA-125) と逆ジオ解決 (PA-306) からは Text ジョブが入らない。EXIF の更新から入るかは未確認 (remaining へ)。] `photo_store::rebuild_search_text(ino)` (段 2-D の `Text` ジョブ本体):
      材料 = `filename`、`virtual_path` の末尾 3 階層、`place_label`、`full_address`、`camera_make/model`、`lens_model`、
      人物表示名 (`photo_asset_faces → photo_face_clusters → photo_person_clusters → photo_people.display_name` + aliases)、
      `media_image_captions.caption_text` + keywords、OCR 本文 (`media_transcriptions.transcription_json` から `text` を連結、
      `api/media_meta.rs extract_transcription_payload` を再利用)、ラベル名 ja/en (段 5)。
      `common/text_tokens.rs` (新設、`rag_search.rs:1697 tokenize_query` を移動して `pub`) で分割し空白連結 → FTS 行を DELETE+INSERT。
      **Text ジョブの投入点**: `apply_index_result`、`upsert_media_metadata` (EXIF)、`upsert_image_caption`、`upsert_transcription`、
      人物の命名・統合 (`api/mod.rs:510` の `person` 変更系)、逆ジオ解決 (`places.rs:548-586`)、`PhotoEvent::AssetsMoved`。
      投入は全部 `try_send` (満杯なら落として起動時の整合 3-E で拾う)。
- [x] **3-D 検索** `photo_store::search_fts(scope, query, limit) -> Vec<(ino, rank)>`:
      クエリを空白で割り、語ごとに `text_tokens` のバイグラムを `"..."` フレーズにして `AND` で連結、`ORDER BY bm25(photo_search_fts)`。
      分割結果が空 (かな 1 文字など) なら語彙検索は空を返す。ino に `append_user_index_filter` 相当は融合後の SQL 段で掛けるので不要。
- [x] **3-E 起動時の整合**: FTS に無い ino を `Text` ジョブに流す (`try_send` の取りこぼし補完、段 2-E と同じ場所)。
- [x] **3-F テスト** [→ 実装: 種は東京タワー / IMG_0001 / EOS R6 / ILCE-7M4 / 松島。「渋谷区」と人物名は入っていない (remaining へ)。]: `media_metadata.rs:1488 frame_captions_expire_with_the_content_and_independently` を写して image-caption 版。
      `text_tokens` は既存 3 テスト (`rag_search.rs:2187-2204`) を移動。`search_fts` は Fixture に「東京タワー」「渋谷区」「IMG_0001」
      「EOS R6」「田中」を種にして 2 文字・3 文字・ASCII・人物名の 5 本。

## 段 4. 融合検索 1 本 — API とチャット

- [x] **4-A `api/photos/search_unified.rs`** [→ 実装: `list_assets_by_inos` は作らず `PhotoAssetQuery.inos` で渡す。候補の深さは 300 件で固定 (7594519)。retriever ごとの足切りが 0520e2b で加わった。labels は撤去。] (新規):
      ```rust
      pub(crate) enum SearchScope { Owner { uid: u32 }, Share { root: String, index_uid: u32 } }
      pub(crate) struct UnifiedSearchRequest { query: String, filters: SearchPhotosRequest /* 既存 :149-175 */, labels: Vec<String>, limit, offset }
      pub(crate) async fn unified_photo_search(state, scope, req) -> Result<PhotoSearchResponse, String>
      ```
      1. `query` が空 → 既存 `search_assets` の SQL 経路 (時系列、`has_more/next_offset` そのまま) に委譲。
      2. 空でなければ 3 本を `tokio::join!`:
         (a) CLIP: 2-F でエンコード → 2-G `search_by_clip` top **300**。worker 不達なら空 + `degraded: ["clip"]`。
         (b) テキスト unit: `rag_search_photo_files` (`rag_search.rs:173`) に `modality_filter: Option<&[&str]>` を足し
             `["image","video"]` を `must` に (payload 索引 `("modality","keyword")` を `qdrant.rs:190-200` の配列に追加)。top 300。uuid → ino。
         (c) 語彙: 3-D `search_fts` top 300。
      3. **RRF**: `score(ino) = Σ_r w_r / (60 + rank_r)`、`w = {clip: 1.0, text: 1.0, lexical: 1.0}` (段 7 の計測で調整)。
         `fuse_rankings(Vec<Vec<ino>>, weights) -> Vec<(ino, score)>` は純関数で `common/rank_fusion.rs` に (単体テスト対象)。
      4. **SQL フィルタ**: `photo_store::list_assets_by_inos(inos, &PhotoAssetQuery)` (新設。`WHERE id IN (...)` + 既存の
         `media_type / camera / place / gps / date / dir_prefix / person / cluster / labels` appender + `append_user_index_filter`)。
         `semantic_filters_match` (`assets.rs:229-321`) と `semantic_people_filters_match` (`:323-355`) は削除。
      5. **ACL**: `asset_visible_in_photo_index` を融合順に適用 (`Share` は root 配下だけ残す = `CatalogScope::Directory` と同じ判定)。
      6. **ページ**: 可視の融合列に `offset / limit` (既定 60)。`has_more = 残りがある`、`next_offset = offset + 返した件数`。
         `offset + limit > 240` の要求は候補を 600 に広げて再計算 (決定的なので同じ列になる)。
      7. `resolved_people` は今と同じく `resolve_people_from_query` (`assets.rs:633-655`) の候補をチップ用に返す (自動 AND はしない)。
      8. 応答は `PhotoSearchResponse` + `search_meta: { retrievers: {clip, text, lexical}, degraded: [] }`。
- [x] **4-B ルート** [→ 実装: `GET .../similar` は 09-21 に撤去。]: `POST /api/v1/internal/photos/search` (新、`api/mod.rs:406` の隣)。`POST /photos/semantic-search` は
      この段で削除し、フロントの切替 (6-A) を同じコミットに入れる (互換期間は設けない)。`POST /api/v1/public/shares/:token/photos/search` を `shares.rs:2714` の隣に
      (`ensure_photo_share_context` → `SearchScope::Share`)。
      `GET /photos/assets/:id/similar?limit=` (2-G `search_by_point` → 同じ SQL/ACL 段 → `PhotoAssetListResponse`)。
- [x] **4-C チャット** [→ 実装: `labels[]` と `find_similar_photos` は 09-21 に撤去し、今のツールは `photo_search` 1 本。検索語が空のときに SQL の経路を通らない不具合は監査の PA-19。]: `photo_search_impl` (`tools.rs:1466-1678`) の RAG 呼び出し (`:1496-1518`) と `PhotoAssetQuery` 組み立て
      (`:1537-1565`) を `unified_photo_search` 1 回に置き換える。`queries` + `query_match=all` は ino 集合の交差、`any` は融合で扱う。
      `labels[]` 引数を追加 (`schema.rs:266-290` と `runtime.rs:620-639` の許可リスト)。
      **`find_similar_photos(asset_id, limit)`** を追加: `schema.rs:260-297` の隣で定義 (`photo_tools_enabled` ゲート)、
      `tools.rs:630-635` の形で dispatch、`runtime.rs:620` 許可リスト、`subagent.rs:33-44 EXPLORE_TOOLS`、`prompt.rs:263-266` に 1 行。
      結果の形は `photo_search` と同じ (`:1644-1676`)。`search_rag` の説明 (`schema.rs:35`) の誘導文も更新。
- [x] **4-D テスト** [→ 実装: 融合と候補集合の絞り込みのテストは入った。FTS だけで `has_more` を見る統合テストは入っていない (remaining へ)。]: `fuse_rankings` (順序・重み・欠損 retriever)、`list_assets_by_inos` (Fixture)、
      `unified_photo_search` を `shares.rs:3838 test_state()` 方式で CLIP/テキスト retriever を空にし FTS だけで 1 本
      (ページ境界 `has_more` を検査)。`tools.rs:2023-2097` に `find_similar_photos` の引数解釈。

## 段 5. ゼロショットラベル — **2026-09-21 に全廃**

実装して dev に載せたが、実写真で誤りが多すぎたためユーザー判断で撤去した
(521 枚中 121 枚が「川・湖」、中身はフィギュアの物撮り)。固定語彙に対する softmax は
語彙外の被写体にも必ずどれかへ質量を寄せるので、閾値の校正では直らない。

撤去の内訳は [photo-search-cut-and-feature-removal-2026-09-21.md](../done/photo-search-cut-and-feature-removal-2026-09-21.md) 段 2。
この段の 5-A〜5-E は**もう存在しない**。

## 段 6. UI

- [x] **6-A トグル撤去** (`PhotoFilterBar.tsx:149-181`、`PhotoExplorer.tsx:152-162 filterValues.aiSearch`、`:260-289` の 2 つの payload 関数、
      `:291-337 loadAssets` の分岐、`:339-370 loadMoreAssets`): 検索タブは常に `POST {apiBasePath}/search` (共有は同名の public ルート)。
      `query` が空でも同じエンドポイント (backend が SQL 経路に委譲)。**`query` が非空のときは `sortPhotoAssets` を掛けず融合順を保つ**。
      `SEMANTIC_SEARCH_LIMIT` (`photoGallery.ts:22`) を削除、ページは `PHOTO_PAGE_SIZE`。
      i18n: `photos.search.aiToggle`、`photos.searchPlaceholderAi`、`photos.errors.semanticSearch` を ja/en から削除し、
      `photos.errors.search` に統一 (`translationKeys.test.ts` が両言語を検査)。
- [x] **6-B 「似た写真」** (2026-09-21 に撤去): 2 か所。(1) `PhotoSelectionToolbar` (`PhotoExplorer.tsx:1256-1274`) に選択 1 件のときだけ出る action、
      (2) `FullPreviewOverlay` のツールバーにボタン。どちらも `GET /photos/assets/:id/similar` を叩き、検索タブを
      「〈ファイル名〉に似た写真」モード (検索欄を空にし、ヘッダにチップ + × で解除) にして結果を表示。
- [x] **6-C ラベルチップ** (2026-09-21 に撤去): 検索タブのフィルタバー下に `PhotoLabelChips` (新規、`GET /photos/labels` の件数付き、複数選択 → `labels[]`)。
      クラスは `index.css` に `.photo-label-chip` / `.is-selected` を定義 (`styleConventions.test.ts`)、色はトークンのみ (`viewerColors.test.ts`)。
      `.photo-filter-grid` (`index.css:2881-2883`, `:3088-3090`) は触らず、チップは別行。ラベル名は `photos.labels.<key>` を ja/en 両方に。
- [x] **6-D `search_meta.degraded`** が非空なら検索欄の下に 1 行「意味検索が一時的に使えません (語彙検索のみ)」。
- [x] **6-E 設定画面**: `UnifiedConfigForm.tsx:1086` の隣に `photo_semantic_search_enabled` のトグル。
- [x] **6-F テスト**: `photoGallery.test.ts` に payload 組み立ての純関数 (`buildSearchPayload`) を切り出して検査。
      `pnpm test` (規約テスト群 + i18n) と `eslint` / `tsc` を通す (react-hooks-lint-conventions)。

## 段 7. 実機検証と記録

[image-search-unified-remaining-2026-09-28.md](../open/image-search-unified-remaining-2026-09-28.md) に移した。2026-09-21 に dev で、足切りの前後の件数と CDP での目視 (電車・夜景・ケーキ) まではやった。
利用者向け文書 (`docs/ai-features.md`・`docs/architecture.md`) の更新は 2026-09-28 に済ませた。

## 気を付けること

- **モデルを替えるときは作り直す**: `photo_clip_v1` を消し、`photo_assets.image_embedding / clip_published_model` を NULL にして
  `run_photo_index_scan` を全件でやり直す。新旧混在を扱うコードは書かない (上の「移行は扱わない」)。
- **SigLIP のテキスト側 `padding="max_length"`**。忘れると精度が大きく落ちる。段 0 のスクリプトで両方測って確認する。
- **Qdrant の ACL payload は「ヒント」**。正は `asset_visible_in_photo_index` の後段検査 (rag と同じ規約、`rag_search.rs:880-883`)。
  写真コレクションの前置フィルタは `acl_principals any / owner_uid` の `should` 2 腕だけ (`is_empty` は旧点用なので付けない)。
- **単一 writer**: FTS の DELETE+INSERT (とラベルの書き込み。ラベルは 09-21 に撤去) は `self.writer()` + `begin_write` (`db.rs:53-69`)。
  Qdrant への HTTP を writer ロックの中で待たない (`photo_store/mod.rs:348-349` の規約)。
- **`tasks:clip` は GPU グループのスロットを使う** (task-queue-and-stage-batching)。作り直し後の全件索引は既存キューに載せるだけで、
  優先度は通常の写真索引と同じにする (変換・サムネより下)。
- **AI ノード**: `PHOTO_IMAGE_EMBEDDING_MODEL` と `PHOTO_IMAGE_EMBEDDING_TRUST_REMOTE_CODE` を全ノードの `[env]` に同じ値で。
  `docs/setup.md:117` の注意書きに `encode-text` も同じ worker が返す旨を足す。
- **`_INFERENCE_LOCK` を取らない `encode-text`** は画像バッチと GPU を同時に使う。`face_runtime.lock` で直列化されるので安全だが、
  画像 16 枚のバッチ 1 回分 (数秒) は待つ。LRU キャッシュ (2-F) と常駐 (1-F) で体感を抑える。

## 入れないもの

| 案 | 理由 |
| --- | --- |
| FTS5 `tokenize='trigram'` | 2 文字の日本語が 0 件 (2026-09-08 計測)。バイグラム事前分割で解決 |
| VLM を良いモデルに替えて全件再キャプション | 内容検索の主経路を LLM に置くのは重く、VLM 無し環境で検索がゼロになる。既定変更は remaining.md 8 の別判断 |
| 日本語→英語をチャット LLM で翻訳して英語 CLIP に渡す | 検索 1 回に LLM 往復。多言語モデルで解く。英語モデル環境向けの後回し候補 |
| `rag_units_v3` に named vector で CLIP を同居 | unit (チャンク) と asset (写真 1 枚) で寿命と ACL 更新の単位が違う |
| SQLite BLOB を Rust で全走査 | ページング・ACL 前置・by-id 検索が Qdrant ならただで付く。Qdrant は RAG で既に必須 |
| sqlite-vec | ネイティブ拡張の配布が増える |
| Immich / PhotoPrism 同居 | 写真の正は VFS。二重索引と二重 ACL |
| 既存 DB・旧モデルベクトルの移行、旧エンドポイントの互換 | 稼働系は dev のみで破棄して作り直す (2026-09-20 指示)。段 0 でモデルを決めてから構築する |
| チャット結果の写真カード (`runtime.rs:507` の例外化) | 提案 1〜5 の外。統合後に別件で |
| 動画のフレーム CLIP | 提案 1〜5 の外。`frame_units` に載せる設計は容易なので後続 → [video-search-2026-09-20.md](video-search-2026-09-20.md) で入れた |

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 0 | モデル計測・しきい値 | ✅ 2026-09-20 (dev 実写真、上の表) |
| 1 | ai-worker: AutoModel / encode-text / ゲート / 常駐 / 既定変更 | ✅ 89 テスト + dev 実機で encode-text と SigLIP 2 ロードを確認 |
| 2 | backend 基盤: 設定 / Qdrant 共有クライアント / DDL / 公開 worker / 整合 | ✅ 実装・単体テスト。dev の `photo_clip_v1` に 1,094 点が入っている (2026-09-28) |
| 3 | キャプション RDB 化 / FTS5 バイグラム / 再利用 | ✅ 実装・単体テスト |
| 4 | 融合検索 API / 共有 / 似た写真 / チャット 2 ツール | ✅ 実装・単体テスト。似た写真と 2 本目のツール (`find_similar_photos`) は 09-21 に撤去 |
| 5 | ゼロショットラベル (語彙 / 採点 / API / フィルタ) | ❌ 2026-09-21 に全廃 (実写真で誤りが多すぎた)。上の段 5 参照 |
| 6 | UI: トグル撤去 / 似た写真 / ラベルチップ / 設定 | ✅ lint 0 エラー・vitest 489 件・tsc クリーン。うち「似た写真」とラベルチップは 2026-09-21 に撤去 |
| 7 | 実機検証 (作り直した dev で全件索引 → 検索) ・記録・done 移動 | → remaining の文書へ移した (2026-09-21 に dev で検索を実測 → 足切りが無い問題が出て別計画で修正) |
