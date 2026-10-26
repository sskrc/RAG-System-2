# EmbeddingGemma 2 と bge-m3 の比較 (2026-10-08)

> 2026-10-26: 所有者の指示で done に移した (この調査から出る修正は行わない)。

埋め込みモデルを bge-m3 から EmbeddingGemma 2 (2026-10-06 公開) に替えられるかを調べた。
公開資料と JMTEB の成績表を読み、このリポジトリの中で bge-m3 に依存している箇所を拾った。
手元の文書で検索の質は測っていない。EmbeddingGemma 2 の日本語の成績も、まだどこにも出ていない。

この文書は調査で、替えるかどうかの判断と手順は書いていない。

## EmbeddingGemma 2 の仕様

出典は Hugging Face のモデルカード (google/embeddinggemma-2) と公開記事。

| 項目 | EmbeddingGemma 2 | bge-m3 (いまの既定) |
| --- | --- | --- |
| パラメータ | 740M (テキスト 270M + 画像 170M + 音声 300M) | 568M |
| 次元 | 768 (Matryoshka で 512 / 256 / 128 に切れる。256 まではほぼ劣化なし) | 1024 |
| 文脈長 | 8,192 トークン (画像 1 枚 = 280、動画 1 フレーム = 140、音声 1 秒 = 25) | 8,192 トークン |
| 入力の前置き | 必須。検索語は `task: search result \| query: …`、文書は `title: none \| text: …` | 不要 |
| 精度 | float16 は不可 (NaN か劣化)。bfloat16 か float32 | 制約なし |
| GGUF | ggml-org/embeddinggemma-2-GGUF (Q8_0 310 MB / BF16 558 MB) | ggml-org/bge-m3-Q8_0-GGUF (634 MB) |
| ライセンス | Apache 2.0 | MIT |

公表された成績 (768 次元) は、MTEB 多言語 v2 が 61.36、英語 v2 が 68.46、コード v1 が 78.68、MIEB が 64.64。
初代 (embeddinggemma-300m) と比べると、コードは 68.76 → 78.68 と上がったが、多言語の平均は 61.15 → 61.36 でほぼ同じ。
テキストを受け持つ部分は 270M で、初代の 308M より小さい。

## 日本語での成績 (JMTEB)

EmbeddingGemma 2 の JMTEB はまだ無い。初代の成績を下に並べる。
出典は JMTEB リポジトリから消える直前の `leaderboard.md` (sbintuitions/JMTEB dc3bc428、2025-12-24)。

| モデル | 平均 | Retrieval | STS | Classification | Reranking | Clustering |
| --- | --- | --- | --- | --- | --- | --- |
| cl-nagoya/ruri-v3-310m | 75.85 | 76.03 | 81.59 | 77.65 | 85.84 | 50.52 |
| BAAI/bge-m3 | 72.46 | 72.15 | 79.74 | 74.10 | 84.10 | 45.56 |
| google/embeddinggemma-300m | 70.59 | 65.91 | 82.74 | 76.14 | 80.93 | 49.48 |

RAG に効くのは Retrieval で、そこで初代は bge-m3 より 6 点低い。差が大きいのは次の 3 つ (nDCG@10)。

| データセット | 中身 | bge-m3 | embeddinggemma-300m |
| --- | --- | --- | --- |
| miracl_retrieval | Wikipedia の段落 | 73.48 | 35.28 |
| mrtydi | Wikipedia の段落 | 45.18 | 13.86 |
| mldr_retrieval | 長い文書 | 51.26 | 34.66 |

STS と分類では初代のほうが上だった。多言語の平均が bge-m3 と同等以上でも、日本語の検索では負けている。
secon.dev の記事 (2025-09-18) が出した平均 58.10 は、transformers の不具合が直る前の数字なので使わない。

## このリポジトリで bge-m3 に依存している所

1. **llama-server の版**。いまの native stack (`native-stack-20260804.1`) の llama.cpp は、EmbeddingGemma 2 の構造 `gemma-embedding2` を知らない。対応は llama.cpp PR #30054 (2026-10-06) からで、古い版では「unknown model architecture」で読めない。CUDA・Vulkan・OpenVINO・CPU と arm64 の全バンドルに関わる。
2. **画像と音声は llama-server から使えない**。llama.cpp issue #30082 によると、`/embedding` は `image_data` を黙って捨て、文字列だけの埋め込みを返す (違う画像 3 枚の cos が 1.0000)。issue は「not planned」で閉じられた。マルチモーダルとして使うには、ai-worker (Python) の sentence-transformers を通すしかない。
3. **入力の前置き**。いまは検索語にも文書にも何も付けていない。EmbeddingGemma は前置きが前提なので、検索側 (`rag_search.rs`) と索引側 (`rag_index_worker/units.rs`) の両方に要る。
4. **次元**。`AI_VECTOR_SIZE` の既定が 1024 (`rag_index_worker/config.rs` の `DEFAULT_VECTOR_SIZE`)。768 に変えると Qdrant のコレクションを作り直し、全ファイルのインデックスをやり直すことになる。
5. **bge-m3 の cosine で測って決めた足切り**。
   - `api/photos/search_unified.rs` の `TEXT_MIN_SCORE = 0.52`。dev で「一致しない検索の最高点は 0.39〜0.49、一致する検索は 0.55 超」と測り、その間を取った値。
   - `ai_chat/rag_search.rs` の `NEAR_DUPLICATE_VARIANT_COSINE = 0.97` (句読点だけ違う検索語を 1 本にまとめる閾値)。
   - `rag_search_photo_scored_uuids` が返す `best_score` も bge-m3 の cosine を前提に書かれている。
   モデルが替わると cosine の分布が変わるので、どれも測り直しになる。
6. **float16 の制約**。GPU の llama-server が Q8_0 の計算の一部を f16 で行うかどうかは確かめていない。Pascal 機は Vulkan で動いている (pascal-gpu-vulkan-fallback)。

写真の画像検索は SigLIP 2 (`PHOTO_IMAGE_EMBEDDING_MODEL = google/siglip2-base-patch16-256`) で、bge-m3 とは別系統。
EmbeddingGemma 2 の MIEB 64.64 を SigLIP 2 base と並べた比較は見つからなかった。

## 未確認の点

- EmbeddingGemma 2 の JMTEB、特に Retrieval。初代の弱さ (miracl・mrtydi) が残っているか。
- 手元の文書 (日本語の PDF・Office・文字起こし) で、bge-m3 と比べてどうなるか。
- EmbeddingGemma 2 の画像検索が、日本語の検索語で SigLIP 2 にどこまで迫るか。classmethod の試用記事 (2026-10) では「犬」「猫」程度は分かれたが、「ミニチュアダックスフンド」で距離が大きく出た。
- llama-server で GPU に載せたときに float16 の問題が出るか。

## 出典

- google/embeddinggemma-2 のモデルカード (Hugging Face)
- ggml-org/embeddinggemma-2-GGUF (Hugging Face)
- llama.cpp PR #30054「model: support embeddinggemma2」、issue #30082
- sbintuitions/JMTEB の `leaderboard.md` (dc3bc428)
- cellcog.ai「EmbeddingGemma 2: Benchmarks, Specs and How to Run It」
- SiliconANGLE (2026-10-06)「Google expands EmbeddingGemma beyond text to images, audio and video」
- secon.dev「Embedding Gemma 300M 文章ベクトルの日本語性能を JMTEB で測る」(2025-09-18)
- DevelopersIO「embeddinggemma-2を使って画像をembeddingしてみる」
