# Yomitoku の OCR — 主因を直したあとに残っている事実 (2026-09-28)

調査だけ。直し方は [yomitoku-ocr-speedup-remaining-2026-09-28.md](../../plan/open/yomitoku-ocr-speedup-remaining-2026-09-28.md)。

元の調査 [yomitoku-ocr-slow-2026-09-21.md](../done/yomitoku-ocr-slow-2026-09-21.md) の主因
(PARSeq 認識器が呼ぶたびに DataLoader のワーカー 4 本を forkserver で起動していた) は、2026-09-21 に `num_workers=0` にして直した。
ここには、その調査のうち**まだ効いている事実**だけを移した。数字は元の調査のもの (dev の RTX 2060 12GB で実測)。

2026-09-28 に dev の venv を確かめた: Python 3.14.4 / yomitoku 0.4.1 / torch 2.14.0。`ocr_worker.py` は段 1 のあと変わっていない。

## 次に効くのは TextDetector

num_workers=0 にしたあとの段別 (実写真での実測):

| 段 | 時間 |
| --- | --- |
| TextRecognizer | 0.0004 – 2.88 s (文字が無い画像では 1 ms 未満) |
| **TextDetector** | **0.44 – 4.70 s** |
| LayoutParser | 0.08 – 0.39 s |
| TableStructureRecognizer | 0.0005 – 0.016 s |

**検出器が新しい律速。** 写真によって 10 倍ぶれるので、DBNet の GPU 推論ではなく
CPU 側の後処理 (pyclipper のポリゴン膨張) が箱の候補数に比例している可能性が高い。未調査。

## AR デコードは毎回上限まで回っている

PARSeq は `max_label_length=100` で、全系列が EOS を出したら早期に抜ける実装になっている
(`models/parseq.py:188-192`)。しかし 42 行のページで返ってきた logits は `(42, 101, 7310)`、
つまり **101 ステップ全部回っている**。1 箱でも EOS を出さないものがあると打ち切れないため。
上限を下げれば減るはずだが、上表のとおりノイズに埋もれる程度の差しか出ていない
(DataLoader を直したあとに測り直す価値はある)。

段 1 の前に測った、同じページ (42 行の日本語) での比較:

| 条件 | 時間 |
| --- | --- |
| num_workers=0 | 1.92 s |
| num_workers=0 + refine_iters=0 | 1.40 s |
| num_workers=0 + max_label_length=32 | 1.41 s |
| model forward (fp32) | 0.56 s |
| model forward (autocast fp16) | 0.26 s |

`refine_iters` と `max_label_length` の行は、3 回の振れ幅が 1.2〜3.6 秒と大きく、測定ノイズと区別できていない。
段 1 のあと (ノイズの主因が消えた状態) では、まだ測り直していない。

## Yomitoku のバージョンが 0.4.1 に張り付いている

`requirements.lock:76` は `yomitoku==0.4.1`。上げられないのは venv の Python が 3.14 だから。

```
$ pip download yomitoku==0.9.3
ERROR: Ignored the following versions that require a different python version:
  0.10.2 … 0.15.0 Requires-Python >=3.10,<3.14
  0.5.2 … 0.9.5   Requires-Python >=3.10,<3.13
ERROR: No matching distribution found (from versions: 0.4.0.post1.dev0, 0.4.1, 0.5.0, 0.5.1)
```

venv は `async-setup.sh:3504` の `python3 -m venv` で作られ、コンテナ (Ubuntu 26.04) には
`/usr/bin/python3.14` しか無い (`apt-cache` にも 3.13 は無い)。結果として **0.4.1 が上限**。

0.4.1 に無くて 0.15.0 にあるもの:

- **軽量モデル (`lite`)** — 上流が速度のために用意した検出器/認識器の小型版
- **ONNX 推論経路** (`onnxruntime` / `onnxscript` を依存に持つ)
- **PDF 入力** (`pypdfium2`)。今はスキャン PDF に OCR がかからない
  (`documents.rs:317` の `pdftotext` のみで、画像化して OCR する経路は無い)

いずれも torch>=2.6 / Python <3.14 が条件。

## その他の事実

- OCR が走るのは**画像ファイルだけ**。PDF は `pdftotext`、動画は whisper で、
  yomitoku キューには入らない (`ingestion.rs:667`)。
- バックエンドが送る画像は `ai_index_max_image_pixels` = 1,572,864 px (約 1536x1024) まで縮小済み
  (`config.rs:30`)。上の計測もその前後の大きさで行っている。
- モデルのロードは 3.2 秒 (4 モデル)。バッチの先頭で 1 回だけで、`process_yomitoku_batch` が
  バッチ末尾でアンロードするので、画像ごとには乗らない (`ocr.rs:183`)。
- `ai-worker` で `DataLoader` を使っているのは Yomitoku の内部だけ。CLIP は transformers を
  直接、顔は onnxruntime で、同じ問題は持たない。
