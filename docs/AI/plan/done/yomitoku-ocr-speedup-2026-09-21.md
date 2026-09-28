# OCR を速くする (2026-09-21)

調査: [yomitoku-ocr-slow-2026-09-21.md](../../research/done/yomitoku-ocr-slow-2026-09-21.md)。

**段 1 は 2026-09-21 に実施した** (記録は [yomitoku-dataloader-workers-2026-09-21.md](../../prs/yomitoku-dataloader-workers-2026-09-21.md))。
段 2〜6 は [yomitoku-ocr-speedup-remaining-2026-09-28.md](../open/yomitoku-ocr-speedup-remaining-2026-09-28.md) に移した (2026-09-28)。

## 方針

**エンジンは Yomitoku のまま。**「Yomitoku が遅い」のではなく、こちらの環境 (Python 3.14 の
forkserver) と Yomitoku の DataLoader の作り方が噛み合っていないだけで、1 行で 4〜17 倍になる。
エンジンを載せ替えると、日本語の縦書き・帳票の精度と、`ocrRegions.ts` が要求する箱つきの
出力を作り直すことになる。まずコストのかかっていない側から直す。

段は効果の確かさの順に並べてある。段 1 だけで大半が取れる (実際、段 1 だけで 31 倍になった)。

---

## 段 1. 認識器の DataLoader をワーカー無しにする

画像 1 枚 7.7 秒 → 1.9 秒、文字の無い写真 5.1 秒 → 0.30 秒。**これが本体。**
**実装済み (2026-09-21)。サービス越しの実測は実写真 20 枚で 175.6 秒 → 5.7 秒。**

- [x] `apps/ai-worker/ocr_worker.py` の `YomitokuOcrProvider._load_on_device` で、
      `DocumentAnalyzer` を作ったあとに認識器のワーカー数を 0 にする

  ```python
  self.analyzer = DocumentAnalyzer(configs={}, visualize=False, device=device)
  _disable_recognizer_dataloader_workers(self.analyzer)
  ```

  実際は理由を書いたモジュール関数に出した。`_cfg` は private で、0.4.1 の公開経路
  (`configs={"ocr": {"text_recognizer": {"path_cfg": ...}}}`) は yaml ファイルを 1 枚
  配る必要がある。1 属性のためにファイルを増やすより関数 1 個のほうが読める。
  属性名が変わっても OCR 全体は止まらないよう `AttributeError` だけ拾ってログに落とす。

- [x] 検証: dev で `rag-yomitoku` を再起動し、実写真 20 枚を `POST /api/ai/ocr` に通す。
      修正の有無を切り替えて 3 回 / 4 回ずつ測り、**175.6 秒 → 5.7 秒** (1 枚の中央値
      8.35 秒 → 0.27 秒)。出力の JSON は num_workers=4 と **sha256 まで一致**。
      ai-worker の unittest 89 件パス (skip 1)

## 段 2〜6

[yomitoku-ocr-speedup-remaining-2026-09-28.md](../open/yomitoku-ocr-speedup-remaining-2026-09-28.md) に移した。

---

## 採らない案

| 案 | 採らない理由 |
| --- | --- |
| PaddleOCR / RapidOCR (PP-OCRv5) に載せ替え | 速いのは事実だが、日本語の縦書き・帳票・手書きで Yomitoku に劣る。段 1 で 4〜17 倍になるものを、精度を落として取りに行く理由が無い |
| ビジョン LLM (gemma4 等) に OCR をやらせる | 既に索引で使っていて追加コストは小さそうに見えるが、(1) 箱が返らないので `ocrRegions.ts` のオーバーレイが死ぬ、(2) 長い表で作話する、(3) 1 枚あたりの時間は Yomitoku より遅い |
| Tesseract | 日本語の精度が話にならない |
| OCR をアップロード時ではなく検索時に回す | 検索が遅くなるだけで、総量は変わらない |
| `multiprocessing.set_start_method("fork")` に戻す | 起動費用は消えるが、FastAPI + torch のマルチスレッドプロセスから fork するのは 3.14 が既定を変えた理由そのもの。デッドロックを買うことになる |
