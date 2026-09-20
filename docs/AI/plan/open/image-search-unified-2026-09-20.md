# 画像検索の統合 — CLIP を主経路にして入口を 1 つにする (2026-09-20)

調査: [research/open/image-search-architecture-2026-09-20.md](../../research/open/image-search-architecture-2026-09-20.md)。
**未着手。方針の提案段階**で、やるかどうかは決まっていない。

## 方針

- **テキスト→画像 (CLIP 系) を内容検索の主経路にする。** 画像側のベクトルは既に全写真にある。欠けているのは
  テキスト側のエンコードと、検索できる置き場所だけ。VLM キャプションは「読める文字」「説明を聞く」用の補助に降格し、
  VLM が無い環境でも内容検索が成り立つようにする (調査 §4-3, §6)。
- **多言語モデルに替える。** 日本語クエリを直接エンコードできること。`photo_image_embedding_model` で差し替え可能な形は
  既にあるので、既定を SigLIP 2 base (多言語・transformers ネイティブ・0.4B) に寄せ、比較対象に `clip-japanese-base` を置く。
  **実写真で測ってから決める** (段 0)。
- **入口は 1 つ。** PhotoExplorer の検索欄は「AI 検索」トグルを廃し、1 クエリで CLIP・テキスト unit・FTS5 を並列に引いて
  RRF で融合 → SQL フィルタ (人物・場所・日時・カメラ・地図) で AND → ページング。チャットの `photo_search` も同じ関数を呼ぶ。
- **派生テキストは RDB にも置く** (transcript-data-separation)。キャプション本文を SQLite に持ち、FTS5 の材料にし、
  埋め込みモデル交換を VLM 再実行から切り離す。
- **外部 OSS は持ち込まない。** Qdrant・ai-worker・SQLite で足りる。

---

## 段 0. 計測 (半日)

- [ ] dev の実写真 200〜300 枚で、日本語クエリ 20 本の正解セットを人手で作る (`docs/AI/` ではなく scratch)。
- [ ] `openai/clip-vit-base-patch32` (現行)、`google/siglip2-base-patch16-256`、`line-corporation/clip-japanese-base` で
      recall@10 を比べる。ai-worker を経由しない単体スクリプトで良い。VRAM と 1 枚あたりの秒数も記録。
- [ ] 選んだモデルで近似重複の確認しきい値 (`SIMILARITY_EMBEDDING_CONFIRM_THRESHOLD = 0.960`, `similarity.rs:133`) が
      保つか、既存の類似グループで再確認。SigLIP 系は cosine の分布が CLIP と違うので要再調整。

## 段 1. テキスト→画像の経路を作る

- [ ] ai-worker: `POST /api/ai/photo/encode-text` (`texts[]` → L2 正規化ベクトル)。ロード済みの同じモデルで
      `get_text_features` を呼ぶ。レスポンスにモデル ID と次元を含める。
- [ ] `tasks:clip` の起動条件を `similarity_enabled` から `similarity_enabled || photo_semantic_search_enabled` に
      (`photo_index_worker.rs:1166`)。ai-worker `_load_embedding_model` の `photo_similarity_detection_enabled` ゲート (`face_worker.py:409`) も同様。
- [ ] Qdrant に第 2 コレクション `photo_clip_v1` (size = モデル次元, Cosine)。点 = asset 1 つ。
      payload `asset_id, uuid, owner_uid, acl_principals, image_embedding_model, media_type, captured_at`。
      `owner_uid / acl_principals / image_embedding_model` に payload 索引。
      書き込みは `index-result` 受信時 (`api/photos/assets.rs:38` → `photo_store` 保存の直後)。削除は `PhotoEvent` の asset 削除に追従。
      SQLite の `image_embedding` BLOB は類似判定用にそのまま残す (読み手を変えない)。
- [ ] `rag_search.rs` の `acl_prefilter` を共通化して `photo_clip_v1` でも使う。
- [ ] `photo_store::search_by_clip(uid, query_vec, limit, offset)`: Qdrant → `asset_visible_in_photo_index` で後段検査。
- [ ] 既存写真のバックフィル: `image_embedding_model != 現行` の行を `photo_index` に再投入するジョブ
      (Immich と同じく「全件再処理」)。進捗は `/photos/summary` に出す。
- [ ] `photo_image_embedding_model` と `photo_semantic_search_enabled` を `settings_table` に登録
      (config-registry-and-toml の手順、`check-settings-registry.sh` を通す)。

## 段 2. 融合検索 1 本

- [ ] `photo_search::unified(uid, UnifiedQuery) -> Page<Asset>`:
  1. 並列に 3 本: (a) CLIP テキスト→画像 top 300、(b) Qdrant `rag_units_v3` を `modality ∈ {image, video}` フィルタ付きで
     top 300 (payload 索引を `modality` に追加、`qdrant.rs:190-200`)、(c) FTS5 (段 3) top 300。
  2. RRF (k = 60) で asset 単位に融合。クエリに登録人物名が含まれれば `person_ids` フィルタに変換し、
     文字列注入 (`expand_photo_people_query`) は写真経路では使わない。
  3. SQL フィルタで AND (`list_assets_by_ids` + 既存 `append_*_filter`)。
  4. 融合順で `offset / limit` (60 件ページ)。候補 300 で足りなければ「さらに読み込む」で 600 に広げる。
- [ ] `POST /photos/semantic-search` をこの関数に差し替え、`has_more / next_offset` を返す
      (backend-deploy-and-photo-pagination の方式)。`/photos/assets` の `q` は残す (名前・場所の厳密一致用)。
- [ ] チャット `photo_search` を同じ関数へ。`find_similar_photos(asset_id)` を追加 (`photo_clip_v1` の by-id 検索、`ToolKind` 1 つ)。
- [ ] `semantic_filters_match` (`api/photos/assets.rs:229-310`) の Rust 側再実装を SQL 側に寄せて 1 か所にする。

## 段 3. 派生テキストを RDB に置き、FTS5 を張る

- [ ] `media_image_captions(file_uuid, size, mtime, provider, model, caption_text, keywords_json, created_at)` を
      `0001_init.sql` に追加 (db-redesign-no-legacy)。`rag_index_worker` の静止画分岐で Qdrant 書き込みと同時に保存。
      (size, mtime) 指紋で `get_fresh_*` と同じ再利用判定にし、埋め込みモデル交換時は VLM を再実行しない。
- [ ] `photo_search_fts` (FTS5, `tokenize='trigram'` — 日本語の分かち書きが要らない) を
      `filename, virtual_path, place_label, full_address, camera_model, person_names, caption_text, ocr_text` で作る。
      通常表 + トリガで同期。書き込みは `Database::writer()` 経由 (vfs-fsevent-sqlite-writer)。
- [ ] `/photos/assets` の 8 列 LIKE を FTS5 に置き換えるかは計測後に判断 (LIKE `%q%` は索引が効かないので 10 万件超で差が出る)。

## 段 4. UI

- [ ] `PhotoFilterBar` の「AI検索」トグルを撤去し、検索欄 1 つ。結果は融合順、フィルタチップは現行のまま。
      payload に `places[]` を載せる (API は既に受ける)。
- [ ] 各サムネに「似た写真」アクション (段 2 の by-id)。
- [ ] `FileExplorer` の検索欄はディレクトリ内フィルタのまま。写真を探す導線は PhotoExplorer に集約。
- [ ] 実機: rag-system-dev で CDP スナップショット (dev-live-measurement-recipe)。段 0 の正解セットで
      recall@10 を前後比較し、数字を `prs/` に残す。

## 段 5 (任意). ゼロショットラベル

- [ ] 固定語彙 (30〜50 語: スクリーンショット / 書類 / レシート / 料理 / ペット / 風景 / 夜景 / 集合写真 …) を
      段 1 のテキストエンコーダで一度だけベクトル化し、索引時に各写真の cosine 上位 3 (閾値付き) を
      `photo_asset_labels(asset_id, label, score)` に保存。VLM 不要、追加コストは行列積 1 回。
- [ ] PhotoExplorer にラベルのチップ (人物・場所と同列)。`photo_search` に `labels[]` フィルタ。

## 段 6 (任意). 動画

- [ ] 動画は `frame_units` のサンプルフレームで CLIP を取り、asset 1 点に max-pool。`photo_clip_v1` の payload に `media_type=video`。

## 入れないもの

| 案 | 理由 |
| --- | --- |
| VLM を良いモデルに替えて全件再キャプション (`qwen2.5-vl` 等) | 内容検索の主経路を LLM に置くのは 1 枚数秒 × 全件で重く、VLM が無い環境では検索がゼロになる。既定の変更は remaining.md 8 の別判断として残す |
| 日本語→英語をチャット LLM で翻訳して英語 CLIP に渡す | 検索 1 回に LLM 往復が乗る。多言語モデルで解く方が安い。英語モデルを選んだ環境向けのフォールバックとしてなら可 |
| `rag_units_v3` に named vector で CLIP を同居 | unit (ファイルのチャンク) と asset (写真 1 枚) で寿命と ACL 更新の単位が違う。別コレクションの方が壊れない |
| SQLite BLOB を Rust で全走査 (ANN 無し) | 数万枚までは動くが、ページング・ACL 前置フィルタ・by-id 検索が Qdrant なら全部ただで付く。Qdrant は RAG で既に必須 |
| sqlite-vec | ネイティブ拡張の配布が 1 つ増える。Qdrant で足りる |
| Immich / PhotoPrism の同居 | 写真の正は VFS。二重索引と二重 ACL (photo-auto-albums の判断と同じ) |

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 0 | モデル計測 | ⬜ |
| 1 | テキスト→画像経路 (encode-text / photo_clip_v1 / バックフィル) | ⬜ |
| 2 | 融合検索 1 本 + ページング + チャット差し替え | ⬜ |
| 3 | キャプション RDB 化 + FTS5 | ⬜ |
| 4 | UI (トグル撤去 / 似た写真) | ⬜ |
| 5 | ゼロショットラベル (任意) | ⬜ |
| 6 | 動画 (任意) | ⬜ |
