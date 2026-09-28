# 写真検索に足切りを入れ、「似た写真」とカテゴリチップを廃止した (2026-09-21)

計画: [plan/done/photo-search-cut-and-feature-removal-2026-09-21.md](../plan/done/photo-search-cut-and-feature-removal-2026-09-21.md)。
調査: [research/done/photo-search-no-relevance-cut-2026-09-21.md](../research/done/photo-search-no-relevance-cut-2026-09-21.md)。

ユーザー指示 3 件: (1)「似た画像を探す」を廃止 (アクションのみ、「類似」タブは残す)、
(2) 検索のカテゴリチップを廃止 (ラベル付与ごと)、(3) 検索バーに語句を入れても反応しないのを直す。

## 1. 検索が絞り込むようになった

### 何が壊れていたか

retriever は「上位 N 件」を無条件に返す。`CANDIDATES_PER_RETRIEVER = 300` に対して dev のライブラリは
521 件なので、clip 300 ∪ text 300 ≒ 全件が候補に残り、**融合はギャラリー全体を並べ替えているだけ**だった。
画面上は同じ枚数の同じ写真が出るので「反応しない」に見える。

### しきい値の形を決めた実測 (dev、SigLIP 2、写真 521 件)

各 retriever が返した 300 件のスコア分布:

| クエリ | clip 最良 | clip 中央値 | 最良/中央値 | text 最良 | text 中央値 |
| --- | --- | --- | --- | --- | --- |
| 猫 | 0.0974 | 0.0402 | 2.42 | 0.4565 | 0.4347 |
| 犬 | 0.0998 | 0.0460 | 2.17 | 0.5485 | 0.4331 |
| ケーキ | 0.0851 | 0.0333 | 2.56 | 0.4345 | 0.4001 |
| レシート | 0.1274 | 0.0284 | 4.49 | 0.4909 | 0.3534 |
| 夜景 | 0.1244 | 0.0591 | 2.11 | 0.6108 | 0.4941 |
| 電車 | 0.1432 | 0.0583 | 2.46 | 0.6340 | 0.4177 |
| **xyzzy存在しない語** | 0.1107 | 0.0639 | **1.73** | 0.3922 | 0.3280 |
| **あ** | 0.1209 | 0.0931 | **1.30** | 0.4649 | 0.4664 |

分かったこと:

- **絶対コサインだけでは分離しない。** 無意味語の最良 0.1107 は「ケーキ」の 0.0851 より**高い**。
  テキストごとにコレクション全体との距離の基準線が違うので、1 つの数字が 2 回同じ意味にならない。
- **分布の形は分離する。** 当たりのあるクエリは尖る (最良が自分の中央値の 2.11〜4.49 倍)。
  無いクエリは平ら (1.73 / 1.30)。
- **text (bge-m3) は逆。** 尺度はクエリ間で安定 (外れの最良は 0.39〜0.49、当たりは 0.55 以上) だが、
  分布はどちらも平らなので倍率が効かない。

### 入れたもの

`api/photos/search_unified.rs`:

- `clip_candidates` が Qdrant の `score` を読み、**`max(絶対値, そのクエリ自身の中央値 × 倍率)`** で足切り。
  既定 `CLIP_MIN_SCORE = 0.06` / `CLIP_MIN_MEDIAN_RATIO = 1.5`。
  絶対値だけだと平らな分布が丸ごと通り、倍率だけだとライブラリの多くが当たるクエリを切ってしまうので両方。
- `text_candidates` が bge-m3 の生コサイン (`best_score`) で足切り。`TEXT_MIN_SCORE = 0.52`
  (外れの最大 0.4909 と当たりの最小 0.5599 の中点)。
- `lexical` は FTS5 の MATCH なので足切り無し (当たりしか返さない)。
- `keep_above` が切った結果を `tracing::debug!` に出す (`min_score` / `total` / `kept` / `best` / `median`)。
  再ビルドせずにしきい値を判断できる唯一の場所。
- 3 つとも設定で上書きできる: `PHOTO_SEARCH_CLIP_MIN_SCORE` / `PHOTO_SEARCH_CLIP_MIN_MEDIAN_RATIO` /
  `PHOTO_SEARCH_TEXT_MIN_SCORE`。

付随して:

- `rag_search_photo_uuids` → `rag_search_photo_scored_uuids` (uuid とスコアを返す)。
- `inos_for_file_uuids` → `inos_for_file_uuids_in_order` (`Vec<Option<i64>>`)。uuid → ino で行が落ちるため、
  詰めるとスコアとの対応がずれる。
- `moments` (動画の一致時刻) を足切り後の集合に揃える。

## 2. 「似た写真を探す」の廃止

| 層 | 消したもの |
| --- | --- |
| frontend | `PhotoExplorer` の `similarSource` / `setSimilarMode` / `runSimilarSearch` / `findSimilarToSelection` / 選択ツールバーの `find-similar` / 検索タブのチップ、`FullPreviewOverlay` の `onFindSimilarPhotos` |
| i18n | `photos.similar.*`、`photos.errors.similarSearch` (ja / en) |
| HTTP | `GET /photos/assets/:id/similar`、`similar_assets` / `similar_assets_for` / `SimilarQuery` / `similar_point_id` / `points_to_inos` |
| チャット | ツール `find_similar_photos` (schema / `ToolKind` / `runtime.rs` の引数表 / subagent 許可リスト / 実装 / プロンプトの案内行) |

**「類似」タブは残した** — 別機能 (pHash + 画像ベクトルで重複を束ねて一括削除する `photo_similarity_worker`)。

## 3. ゼロショットラベル (カテゴリチップ) の全廃

dev の実データでの判定がそもそも当たっていなかった: 521 枚中 **「川・湖」121 枚**、中身はフィギュアの物撮りが大半。
固定 42 語の softmax は語彙外の被写体にも必ずどれかへ質量を寄せるので、閾値の校正では直らない。

| 層 | 消したもの |
| --- | --- |
| frontend | `PhotoLabelChips.tsx`、`selectedLabels` / `toggleLabel`、ペイロードの `labels` / `label_match`、`.photo-label-chip*` (CSS) |
| i18n | `photos.labels.*` (42 語 + `groupLabel`) |
| backend | `common/photo_labels.rs`、`photo_embedding::label_min_prob`、`photo_store` の `replace_asset_labels` / `labels_for_asset` / `label_counts` / `PhotoAssetQuery.labels` / `label_match_all`、FTS 語彙文書のラベル語 |
| HTTP | `GET /photos/labels`、`SearchPhotosRequest.labels` / `label_match` |
| worker | `photo_search_index_worker` の `score_labels` / `LABELS_PER_ASSET` / `LOGIT_SCALE` / `WorkerState` のラベル 3 フィールド |
| チャット | `photo_search` の `labels` 引数 (schema の enum / `PhotoMediaFilters.labels` / プロンプトの案内行) |
| DDL | `photo_asset_labels` 表と索引 (`0001_init.sql` を直接書き換え) |
| 設定 | `PHOTO_LABEL_MIN_PROB` |

## 検証

### 検索が絞り込むようになったか (dev、同じ 521 件、足切り後)

| クエリ | 変更前 | 変更後 | clip / lexical / text |
| --- | --- | --- | --- |
| 猫 | 200 (`has_more`) | **13** | 13 / 0 / 0 |
| 犬 | 200 (`has_more`) | **10** | 9 / 0 / 1 |
| ケーキ | 200 (`has_more`) | **14** | 14 / 0 / 0 |
| レシート | 200 (`has_more`) | **23** | 23 / 1 / 0 |
| 夜景 | 200 (`has_more`) | **69** | 11 / 6 / 66 |
| 電車 | 200 (`has_more`) | **57** | 53 / 43 / 27 |
| 東京 | 200 (`has_more`) | **13** | 4 / 10 / 0 |
| xyzzy存在しない語 | 200 (`has_more`) | **6** | 6 / 0 / 0 |
| あ | 200 (`has_more`) | **0** | 0 / 0 / 0 |

全クエリで `has_more=false`。「521 件中 200 件が常に出る」状態は消えた。

### 目視 (CDP、`http://10.172.186.130:28080/photos` → 検索タブ)

- **電車** — 上位 30 枚すべて列車・駅・車内。カテゴリチップの行が消えていることも同じ画面で確認。
- **夜景** — 先頭行が繁華街の夜景、続いて夕景と水辺 (text retriever が 66 件寄せた分)。
- **ケーキ** — 14 件。ライブラリにケーキが無いので当たりは無いが、**200 件ではなく 14 件**に落ちる。
- プレビューのボタン列に「似た写真を探す」が無いことを `aria-label` の列挙で確認。

### テスト

- backend `cargo test --lib`: 419 passed / 0 failed
- frontend `vitest run`: 39 files / 524 passed
- `tsc --noEmit`: エラー 0、`eslint src`: **エラー 0** (警告 252 は既存の `no-explicit-any`)
- `scripts/check-settings-registry.sh`: (a)(b)(c) すべて OK

## 手順のメモ

- しきい値の校正中だけ `/etc/systemd/system/rag-backend.service.d/zz-debug.conf` に
  `Environment=RUST_LOG=fs=debug,info` を置き、`journalctl -u rag-backend | grep "relevance cut"` で分布を読んだ。
  **計測後に削除済み**。同じことをやるならこの drop-in を置き直す。
- 実画面は Node 22 の global `WebSocket` で書いた最小 CDP クライアント
  (`Page.navigate` → 検索タブを `click()` → React の value setter で `<input>` に入力 → `Page.captureScreenshot`)。

## 残していること

- **recall の数値評価はしていない。** 正解セット 20 本での recall@10 比較は
  [image-search-unified-2026-09-20.md](../plan/done/image-search-unified-2026-09-20.md) 段 7 のまま。
  今回測ったのは「絞り込むかどうか」と上位の目視だけ。
- しきい値は dev の 1 ライブラリ (521 件、被写体の偏りが強い) での校正。別のライブラリでは
  `PHOTO_SEARCH_CLIP_MIN_SCORE` / `PHOTO_SEARCH_CLIP_MIN_MEDIAN_RATIO` / `PHOTO_SEARCH_TEXT_MIN_SCORE` で調整する。
- `photo_asset_labels` は DDL からは消したが、既存 dev の `metadata.db` には表が残る
  (`user_version` は最新のまま)。読むコードが無いので無害で、dev を作り直せば消える。
