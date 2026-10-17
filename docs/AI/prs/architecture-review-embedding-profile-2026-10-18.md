# しきい値をモデルごとの表 embedding_profile にし、cosine を 1 つにした (段 P9、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 P9 (AR-76)。前の段: `architecture-review-person-names-2026-10-18.md`。

cosine で切る値は、どれもモデルの尺度の上の数である。SigLIP 2 では、文字のクエリと写真が 0.1 で当たる。bge-m3 では、文と言い換えが 0.6 で当たる。2026-09-21 には「しきい値はモデルの持ち物なので設定にする」と決めていた。ところが、設定で変えられたのは写真の検索の 3 つと RAG の床だけで、残りは定数のままだった。

| 値 | 置き場 | モデル |
| --- | --- | --- |
| 写真の検索の床 0.06・中央値の 1.5 倍 | `search::photos` の定数と設定 | 画像 |
| 写真の検索のキャプションと OCR 0.52 | 同上 | テキスト |
| チャットの動画の場面 0.06・中央値の 2.0 倍・0.12 | `ai_chat::media` の定数 | 画像 |
| 同じ写真 0.96 | `photo_store::similarity` の定数 | 画像 |
| 同じ人 0.55 | 同上 | 顔 |
| 解析し直した顔が前の顔か 0.6 | `photo_store::faces` の定数 | 顔 |
| RAG の床 0.50 | `search::rag` の定数と設定 | テキスト |
| RAG の同じクエリ 0.97 | 同上 | テキスト |

`PHOTO_IMAGE_EMBEDDING_MODEL` でモデルを替えると、検索は設定で合わせられた。しかし、チャットの場面と類似のグループの値は、前のモデルの尺度のまま残った。cosine の実装も 3 つあり (チャット・写真のストア・RAG)、零のベクトルの扱いが違った。

## 変えたこと

- `common::embedding_profile` を置いた。
  - `cosine` は 1 つで、f64 で足す。比べられないとき (長さが違う、空、零のベクトル) は `None` を返す。
  - モデルの種類ごとに、値の型を置いた。
    - `ImageProfile`: 写真の検索の床と倍率、動画の場面の床・倍率・上限、同じ写真
    - `TextProfile`: 写真の検索の文字の床、RAG の床、同じクエリ
    - `FaceProfile`: 同じ人、同じ顔
  - 表の行は、モデルの id の一部で引く (大文字小文字、パス、量子化の違いは同じ行になる)。いまの行は 3 つ。
    - `siglip2-base-patch16-256`
    - `bge-m3`
    - `insightface/buffalo_l`
  - 表に無いモデルは、その種類の最初の行 (既定のモデル) で読む。バックエンドは起動時に、行の無いモデルを警告する。
- 使う側は表を引く。
  - 写真の検索: `configured_image()`・`configured_text()`
  - チャットの場面: クエリをベクトルにしたモデルの行
  - 類似のグループ: その写真のベクトルのモデルの行
  - 顔の照合と、解析し直した顔の対応: その顔のモデルの行
  - RAG: `configured_text()`
- 設定の 4 つ (`PHOTO_SEARCH_CLIP_MIN_SCORE`・`PHOTO_SEARCH_CLIP_MIN_MEDIAN_RATIO`・`PHOTO_SEARCH_TEXT_MIN_SCORE`・`RAG_SEARCH_MIN_DENSE_SCORE`) は、表の値を上書きする手段として残した。既定は空 (= モデルの値) にした。表に無いモデルを測るときに書く。
- 比べるのは同じモデルのベクトルだけ、を残りの 2 か所にも入れた。
  - 類似のグループの見直し (`prune_invalid_pending_similarity_groups`): 段 Z19 で入れたのは、グループを作るときだけだった。
  - 解析し直した顔の対応: 違うモデルの顔は枠の重なりで対応させる。
- 定数 (`CLIP_MIN_SCORE`・`TEXT_MIN_SCORE`・`QUERY_*`・`SIMILARITY_EMBEDDING_CONFIRM_THRESHOLD`・`FACE_CLUSTER_COSINE_THRESHOLD`・`SAME_FACE_COSINE`・`DEFAULT_MIN_DENSE_SCORE`・`NEAR_DUPLICATE_VARIANT_COSINE`) と、3 つの cosine を消した。測った経緯のコメントは、値を使う場所に残した。

## 確かめたこと

- 全体の試験 (Rust 1578 件)・clippy が通った。
  - 足した試験:
    - cosine は比べられないものに `None` を返す。
    - 行はモデルの id の一部で引ける (`/opt/models/BGE-M3-f16.gguf` も bge-m3)。行の無いモデルは既定の行で読む。
    - どの行の値も cosine の範囲にある (場面の床は上限以下、同じ顔は同じ人より上)。
    - 番人: `fn cosine` と `.sqrt() * ` は、このモジュールの外に書かない。
  - 置き換えた試験: 動画の場面の足切り、同じクエリの判定、同じ写真の確認は、表の値を渡す。
- dev に入れて再起動した。2 つのモデル (`google/siglip2-base-patch16-256` と `bge-m3-q8_0.gguf`) は行があり、警告は出なかった。dev の環境には 4 つの設定が無いので、表の値で切る。
- 写真の検索の `?debug=1` の足切りは、表の値どおりだった。

  | クエリ | 画像の足切り | 中央値 | 文字の足切り |
  | --- | --- | --- | --- |
  | 海 | 0.1175 | 0.0783 (の 1.5 倍) | 0.52 |
  | ケーキ | 0.06 (床) | 0.0385 | 0.52 |
  | 猫 | 0.0645 | 0.0430 (の 1.5 倍) | 0.52 |
