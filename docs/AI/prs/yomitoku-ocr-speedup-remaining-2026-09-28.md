# OCR 高速化の残り: 検出器の前処理を GPU に、認識器を fp16 に、1 枚ごとの時間を記録 (2026-09-28)

方針: [yomitoku-ocr-speedup-remaining-2026-09-28.md](../plan/done/yomitoku-ocr-speedup-remaining-2026-09-28.md)。
調査と数字: [yomitoku-ocr-slow-remaining-2026-09-28.md](../research/done/yomitoku-ocr-slow-remaining-2026-09-28.md)。

## 入ったもの

| 段 | 何を変えたか | どこ |
| --- | --- | --- |
| 3 | 検出器の `preprocess` を差し替え、縮小までは元と同じ float32、そのあとの「255 で割る → float64 で平均と標準偏差 → float32」を GPU で計算する (`_normalize_detector_input_on_gpu`)。CUDA のときだけ。属性が無い・import に失敗したら元のまま、実行中に失敗したらその画像は numpy の経路に戻る | `apps/ai-worker/ocr_worker.py` |
| 2 | 認識器の `model.forward` を fp16 の autocast で包み、logits を float32 に戻す (`_run_recognizer_in_fp16`)。CUDA かつ compute capability 7 以上のときだけ。fp16 で一度失敗したら以後は fp32 | `apps/ai-worker/ocr_worker.py` |
| 5 | `OcrOutcome` に `duration_ms` を足し、1 枚ごとに `OCR` のイベントを監査ログに出す (`duration_ms; provider; device; text_chars; warnings`)。OCR の子タスクの結果にも載せて、親の組み立て直しで落とさない | `workers/rag_index_worker/ocr.rs`、`workers/rag_index_worker/mod.rs` |

テストは `apps/ai-worker/tests/test_ocr_worker_speedups.py` に 11 本。
GPU 版の前処理が Yomitoku 自身の `preprocess` とビット単位で一致すること (CPU で 3 サイズ) を確かめる。
ほかに、CPU や Pascal 相当では差し替えないこと、失敗したら元に戻ること、fp16 が float32 を返すことも確かめる。

## 判断

- **`analyzer(img)` を autocast で囲む方式は使わない。** DocumentAnalyzer は OCR を別スレッドで動かし、autocast はスレッドごとなので効かない。
- **255 は GPU 上のテンソルで割る。** Python の数値で割ると、torch が CUDA 上で逆数の掛け算に変え、numpy と 1ulp ずれる。
- **検出器は fp16 にしない。** 箱の座標が 1〜28px ずれ、最終テキストが変わる画像が 12 → 21 枚に増えるのに、全体では 11% しか速くならない。
- **検出器の閾値は変えない。** 候補のループはもともと 0.5 s しかなく、閾値を上げると箱が消える。
- **`max_label_length` は 100 のまま。** AR のループは大半の画像で早く抜けていて、64 にしても正しい長い行が切れる。
- **Python 3.13 化 (段 6) は着手しない。** OCR はもう索引の律速ではない (キャプションの 3% 前後)。

## 確認

- ai-worker の unittest 100 件通過 (skip 1)。
- `rag-yomitoku.service` を再起動して、サービス越しに変更の前後を交互に叩いた (比較のために HEAD の `ocr_worker.py` を読む仮のインスタンスを別ポートに立て、終わったら止めた)。

  | 画像 | 変更前 | 変更後 | 出力 |
  | --- | --- | --- | --- |
  | 実写真 20 枚 (元の調査と同じ)、3 回 | 6.54 / 6.45 / 6.55 s | 5.85 / 5.75 / 5.73 s | 同じ |
  | 文字の多い写真 43 枚 + ページ 5 枚、2 回 | 44.0 / 69.6 s | 28.6 / 37.2 s | 36/48 枚が同じ。差は 176/93,740 字 (fp16 で変わる箱) |

- 段 5: dev の FUSE のマウントに日本語のページを 1 枚置き、`OCR … duration_ms=2622; provider=yomitoku; device=cuda; text_chars=1639` の行が監査ログに出たのを確かめてから消した。
