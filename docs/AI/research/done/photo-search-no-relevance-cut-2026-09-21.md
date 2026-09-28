# 写真検索が「何を入れても同じ」理由 (2026-09-21)

調査だけ。直し方は [plan/done/photo-search-cut-and-feature-removal-2026-09-21.md](../../plan/done/photo-search-cut-and-feature-removal-2026-09-21.md)。

ユーザー報告:「検索の検索バーに語句を入れても何も反応しない」。

## 結論

検索は**動いている** (リクエストは飛び、順序も変わる) が、**絞り込まれていない**。
retriever が「上位 N 件」を無条件に返すだけで足切りが無いため、ライブラリが N より小さいと
N ≒ 全件になり、融合は**ギャラリー全体を並べ替えているだけ**になる。画面上は
「同じ写真が同じ枚数出ている」ので、反応が無いように見える。

## 実測 (dev `rag-system-dev`、写真 521 件、2026-09-21)

`POST /api/v1/internal/photos/search` に `limit=200` で投げた結果:

| クエリ | 返却 | `has_more` | retrievers (件数) | 先頭 4 件 |
| --- | --- | --- | --- | --- |
| (空) | 200 | true | — (時系列 SQL 経路) | IMG_4616.jpeg … |
| 猫 | 200 | true | clip 300 / text 300 / lexical 0 | 雲隠….webm, 【ゆっくり解説】…, … |
| 犬 | 200 | true | clip 300 / text 300 / lexical 0 | 1000001607.jpg, 38726.jpg, … |
| レシート | 200 | true | clip 300 / text 300 / lexical 1 | 38764.jpg, 38756.jpg, … |
| ケーキ | 200 | true | clip 300 / text 300 / lexical 0 | 38743.jpg, 1000001650.jpg, … |

- **どのクエリでも 200 件 + `has_more`**。521 件のうち clip 300 ∪ text 300 = ほぼ全件が候補に残る。
- CDP で実画面を撮ると、「ケーキ」の上位はフィギュアの写真・店内・人物で、**ケーキは 1 枚も無い**。

## なぜそうなるか

### 1. retriever に足切りが無い

`search_unified.rs` の 3 本はいずれも「深さ `CANDIDATES_PER_RETRIEVER = 300`」だけを渡す。

| retriever | 呼び先 | 返すもの |
| --- | --- | --- |
| clip | `qdrant::query_point_groups(..., depth)` | 近い順に 300 グループ。**遠くても返す** |
| text | `rag_search_photo_uuids(..., depth)` | bge-m3 の上位 300 ファイル。同上 |
| lexical | `photo_store::search_fts(..., depth)` | FTS5 の MATCH なので「当たり」だけ |

`min_score` / `score_threshold` に相当するものは backend 全体で 0 箇所
(`grep -rn "score_threshold\|min_score" apps/backend-rs/src` = 0)。近傍検索には「該当なし」が無く、
300 件求めれば 300 件返る。

### 2. 足切りが無いまま RRF すると、ノイズの多い列が良い列を押し下げる

`rank_fusion::fuse` は `Σ weight / (RRF_K + position)`、`RRF_K = 60`。両方の列が全件を覆っているので、

- clip 1 位 + text 200 位 → `1/61 + 1/260` = 0.0203
- clip 100 位 + text 5 位 → `1/160 + 1/65` = 0.0216 ← **こちらが勝つ**

「ケーキ」に対して text (キャプション/OCR) 側の並びはほぼ無意味なので、その無意味な順位が
clip の正解を後ろへ押す。3 本のうち 1 本しか意見を持たないクエリほど結果が崩れる。

### 3. lexical はほぼ 0 件

上表のとおり `lexical` は 0〜1 件。FTS5 の語彙文書にはファイル名・パス・地名・カメラ・キャプション・OCR が
入るが、「猫」「ケーキ」のような**被写体語**は写真の文字情報には出てこない。設計どおりで、異常ではない。

## 段 7 が未実施だったこと

[plan/done/image-search-unified-2026-09-20.md](../../plan/done/image-search-unified-2026-09-20.md) の進捗表で
段 0〜6 は ✅、**段 7 (実機での recall 計測) だけが ⬜** のまま。上の症状は段 7 で見つかるはずのもの。

## ゼロショットラベル (カテゴリチップ) も当たっていない

同じ画面のチップ行は `photo_asset_labels` の集計。dev の実データで:

`川・湖 121` / `風景 71` / `室内 62` / `街並み 59` / `山 52` / `人物 41` / `神社・寺 33` / `電車 32` …

521 枚中 121 枚が「川・湖」で、実際の中身はフィギュアの物撮りが大半。閾値
(`PHOTO_LABEL_MIN_PROB = 0.15`) の校正は段 5 で行われているが、**SigLIP2 の softmax は
42 語の固定語彙に対して常にどれかへ質量を寄せる**ので、語彙外の被写体が入ると必ず誤ラベルが付く。

## 使った手順

- backend 直叩き: `lxc exec rag-system-dev -- curl -s -X POST http://127.0.0.1:3000/api/v1/internal/photos/search -d '{"limit":200,"query":"猫"}'`
- 実画面: Node 22 の global `WebSocket` で最小 CDP クライアントを書き、`http://10.172.186.130:28080/photos` を
  headless Chrome で開いて検索タブの `<input>` に React の value setter 経由で入力 → `Page.captureScreenshot`。
  (`dev-live-measurement-recipe` / `z-index-bands-and-containing-blocks` と同じ方式)
