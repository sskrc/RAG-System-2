# 写真検索: 足切りを入れ、「似た写真」とカテゴリチップを廃止する (2026-09-21)

調査: [research/done/photo-search-no-relevance-cut-2026-09-21.md](../../research/done/photo-search-no-relevance-cut-2026-09-21.md)。
関連: [plan/done/image-search-unified-2026-09-20.md](image-search-unified-2026-09-20.md) (段 7 は [image-search-unified-remaining-2026-09-28.md](../open/image-search-unified-remaining-2026-09-28.md) に移した)。

ユーザー指示 (2026-09-21):

1. **「似た画像を探す」を完全に廃止**。範囲は**アクションだけ** — 上部タブの「類似」(重複グループ + 一括削除) は残す。
2. **検索に語句を並べる機能 (カテゴリチップ) を完全に廃止**。チップ UI だけでなく**ラベル付与そのもの**も消す。
3. **検索バーに語句を入れても何も反応しない**のを直す。

## 方針

### 足切り (提案 3)

近傍検索に「該当なし」は無い。深さだけを渡す今の呼び方では、ライブラリが深さより小さいと全件が候補になる。
**各 retriever の返したスコアで足を切ってから融合する。**

- 場所は `search_unified.rs` の retriever 3 本。融合 (`rank_fusion`) は触らない — 位置しか見ない設計は正しく、
  問題は「意見を持たない retriever が全件に順位を付けて出してくる」ことの方。
- **絶対しきい値**にする。相対 (上位比) は「全部外れ」のクエリで外れの中の 1 位を残してしまう。
- しきい値は**モデルの持ち物**なので設定にする (`PHOTO_SEARCH_CLIP_MIN_SCORE` / `PHOTO_SEARCH_TEXT_MIN_SCORE`)。
  既定値は dev の実写真で校正する。
- `lexical` は FTS5 の MATCH なので足切り不要 (当たりしか返さない)。
- 切った結果はログに出す (`tracing::debug!` に `best` / `worst_kept` / `total` / `kept`)。
  再ビルド無しにしきい値を判断できる唯一の場所にする。

### 廃止 (提案 1・2)

移行・互換は書かない (稼働系は dev のみ、[db-redesign-no-legacy] の方針どおり DDL は `0001_init.sql` を直接書き換える)。

## 段 1. 「似た写真を探す」の撤去 ✅

- [x] frontend: `PhotoExplorer.tsx` の `similarSource` / `setSimilarMode` / `runSimilarSearch` /
      `findSimilarToSelection` / 選択ツールバーの `find-similar` / 検索タブのチップ表示
- [x] frontend: `FullPreviewOverlay.tsx` の `onFindSimilarPhotos` プロップとボタン
- [x] i18n: `photos.similar.*`、`photos.errors.similarSearch` (ja / en)
- [x] backend: `GET /photos/assets/:id/similar` のルートと `similar_assets` / `similar_assets_for` /
      `SimilarQuery` / `similar_point_id` / `points_to_inos`
- [x] backend: チャットツール `find_similar_photos` (schema / runtime の引数表 / subagent 許可リスト /
      `ToolKind::FindSimilarPhotos` / `find_similar_photos_impl` / プロンプトの案内行)
- [x] 「類似」タブ・`photo_similarity_worker`・`similarity/groups`・`DuplicateDeleteModal` は**残す**

## 段 2. ゼロショットラベルの全廃 ✅

- [x] frontend: `PhotoLabelChips.tsx` を削除、`selectedLabels` / `toggleLabel` / ペイロードの `labels` /
      `label_match`、`index.css` の `.photo-label-chip*`、`photoGallery.test.ts`
- [x] i18n: `photos.labels.*` (42 語 + `groupLabel`) を ja / en から削除
- [x] backend: `common/photo_labels.rs` を削除、`common/mod.rs` の宣言、`photo_embedding::label_min_prob`
- [x] backend: `photo_store` の `replace_asset_labels` / `labels_for_asset` / `label_counts` /
      `PhotoAssetQuery.labels` / `label_match_all` / SQL の `EXISTS` 句 / FTS 語彙文書のラベル語
- [x] backend: `GET /photos/labels` のルートと `list_labels` / `PhotoLabelResponse` / `PhotoLabelListResponse`
- [x] backend: `SearchPhotosRequest.labels` / `label_match`、各呼び出し側の `labels: Vec::new()`
- [x] backend: `photo_search_index_worker` の `score_labels` / `LABELS_PER_ASSET` / `LOGIT_SCALE` /
      `WorkerState` のラベル 3 フィールド / 削除時の `replace_asset_labels(ino, &[])`
- [x] backend: チャット `photo_search` の `labels` 引数 (schema の enum / `PhotoMediaFilters.labels` /
      `runtime.rs` の引数表 / プロンプトの案内行)
- [x] DDL: `0001_init.sql` から `photo_asset_labels` と索引
- [x] 設定: `PHOTO_LABEL_MIN_PROB` を `async-setup.sh` と `docs/settings-reference.toml` から削除

## 段 3. 足切りの実装 ✅

- [x] `rag_search_photo_uuids` → `rag_search_photo_scored_uuids` (uuid とスコアを返す)
- [x] `inos_for_file_uuids` → `inos_for_file_uuids_in_order` (`Vec<Option<i64>>`。スコアと桁を合わせる)
- [x] `clip_candidates` が Qdrant の `score` を読み、`keep_above` で足切り。`moments` も同じ集合に揃える
- [x] `text_candidates` が `best_score` (bge-m3 の生コサイン) で足切り
- [x] `CLIP_MIN_SCORE` / `TEXT_MIN_SCORE` と `PHOTO_SEARCH_*_MIN_SCORE` による上書き
- [x] 設定レジストリに 2 行追加 (`scripts/check-settings-registry.sh` が通ること)

## 段 4. 既定値の校正 (dev 実写真) ✅

- [x] dev に配備し、`RUST_LOG=fs=debug` で 8 クエリの分布を記録
      (実数は [prs/photo-search-cut-and-feature-removal-2026-09-21.md](../../prs/photo-search-cut-and-feature-removal-2026-09-21.md))
- [x] **絶対値だけでは分離しないことが判明** — 無意味語の最良 0.1107 >「ケーキ」0.0851。
      分布の尖り (最良/中央値) で分かれる (当たり 2.11〜4.49 倍、外れ 1.73 / 1.30) ので、
      clip は `max(絶対値, 中央値 × 1.5)` の 2 段に変更。text は尺度が安定しているので絶対値 0.52 のまま
- [x] 検索結果を CDP で目視 (電車 = 列車のみ、夜景 = 夜の街 → 夕景)。カテゴリチップ消滅も同じ画面で確認

## 段 5. 記録 ✅

- [x] `docs/AI/prs/photo-search-cut-and-feature-removal-2026-09-21.md`
- [x] `image-search-unified-2026-09-20.md` の段 5 (❌ 全廃) / 段 6 / 段 7 (🔶) を更新
- [x] 調査を `research/done/` へ、本計画を `plan/done/` へ
      (recall の数値評価は [image-search-unified-2026-09-20.md](image-search-unified-2026-09-20.md) 段 7 の宿題で、本計画の範囲外)

## 気を付けること

- **`moments` は足切り後の集合に揃える**。動画の「一致した時刻」は落とした ino の分まで持っていると、
  UI が出さないバッジのためにメモリを持つだけになる。
- **`inos_for_file_uuids` は詰めない**。uuid → ino で行が落ちるため、詰めるとスコアとの対応がずれる。
- **`lexical` には足切りを入れない**。FTS5 の MATCH は当たりしか返さないので、切ると素直に取りこぼす。
- **「類似」タブは別機能**。`photo_similarity_worker` は pHash + 画像ベクトルで重複を束ねるもので、
  今回消す「似た写真を探す」(Qdrant の近傍) とは経路が違う。

## 入れないもの

| 案 | 理由 |
| --- | --- |
| 相対しきい値 (上位スコアの N%) | 全部外れのクエリで「外れの 1 位」が残る。ユーザーの報告そのものが再現する |
| RRF の重み調整でノイズ列を弱める | 重みは「どの retriever を信じるか」で、「この回に意見があるか」ではない。クエリごとに変わる量を定数で表せない |
| ラベル語彙を増やす / 閾値を上げる | 固定語彙の softmax は語彙外の被写体に必ず質量を寄せる。ユーザー判断で全廃 |
| 「似た写真」を残して精度だけ直す | ユーザー判断で廃止 |
