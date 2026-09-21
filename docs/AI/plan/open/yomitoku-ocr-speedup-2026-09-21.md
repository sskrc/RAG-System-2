# OCR を速くする (2026-09-21)

調査: [research/open/yomitoku-ocr-slow-2026-09-21.md](../../research/open/yomitoku-ocr-slow-2026-09-21.md)。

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

## 段 2. 認識器の forward を fp16 にする

0.56 秒 → 0.26 秒。段 1 のあとでは全体の 1 割強。**段 1 を入れて測り直してから判断する。**

- [ ] `rec.model(...)` を `torch.autocast("cuda", dtype=torch.float16)` の中で呼ぶ経路が要る。
      Yomitoku の `TextRecognizer.__call__` の中なので、`analyzer(img)` を autocast で囲む形にする
      (`.half()` は入力が float32 のままで落ちる。実測済み)
- [ ] 文字の取りこぼし・化けが出ないか、日本語ページ数枚で段 1 の出力と突き合わせる

## 段 3. TextDetector を調べる (段 1 のあとの新しい律速)

段 1 のあと、実写真での段別は TextRecognizer 0.0004〜2.88 秒に対し **TextDetector 0.44〜4.70 秒**。
写真によって 10 倍ぶれるので、GPU 推論ではなく CPU 側の後処理 (pyclipper のポリゴン膨張) が
箱の候補数に比例している疑いがある。

- [ ] 検出器の中で GPU 推論と後処理の時間を分けて測る
- [ ] 箱の候補数と時間の相関を見る。ノイズの多い写真で候補が爆発しているなら、
      `cfg_text_detector_dbnet` の閾値で落とせる

## 段 4. AR デコードの上限を下げる

`max_label_length=100` に対し、返ってくる logits は毎回 101 ステップ。1 箱でも EOS を
出さないと全体が打ち切れないため。32 まで下げると速くなる**気配**はあるが、今の計測では
DataLoader の揺れに埋もれている。

- [ ] 段 1 のあとに、32 / 48 / 64 / 100 で速度と欠落文字を測り直す
- [ ] 下げる場合、1 箱に 32 文字を超える行 (横に長い表のセル、URL) が切れないか確認する

## 段 5. 1 枚あたりの OCR 時間を索引イベントに残す

今は Yomitoku の INFO ログを journal から拾うしかなく、遅くなったことに気づけない。

- [ ] `ocr_image_payload` の結果に所要ミリ秒を足し、`log_index_event` に出す
- [ ] ダッシュボードのベンチマークカードに 1 枚あたりの OCR 時間を出すかは、出してから決める

## 段 6. (別件・大きい) venv の Python を 3.13 に下げて Yomitoku を 0.15 系へ

今の 0.4.1 は Python 3.14 が原因の上限。下げれば `lite` モデル・ONNX 推論経路・PDF 入力が
使えるようになる。ただし **Ubuntu 26.04 の apt に python3.13 は無い** ので、deadsnakes か
uv の管理する standalone build を持ち込むことになり、`async-setup.sh` の venv 生成と
`requirements.lock` の作り方に手が入る。段 1〜5 とは費用が桁違いなので、**段 1 を入れて
なお足りないときに初めて検討する**。

- [ ] 段 2〜5 の後の実測を見て、着手するかを決める

---

## 採らない案

| 案 | 採らない理由 |
| --- | --- |
| PaddleOCR / RapidOCR (PP-OCRv5) に載せ替え | 速いのは事実だが、日本語の縦書き・帳票・手書きで Yomitoku に劣る。段 1 で 4〜17 倍になるものを、精度を落として取りに行く理由が無い |
| ビジョン LLM (gemma4 等) に OCR をやらせる | 既に索引で使っていて追加コストは小さそうに見えるが、(1) 箱が返らないので `ocrRegions.ts` のオーバーレイが死ぬ、(2) 長い表で作話する、(3) 1 枚あたりの時間は Yomitoku より遅い |
| Tesseract | 日本語の精度が話にならない |
| OCR をアップロード時ではなく検索時に回す | 検索が遅くなるだけで、総量は変わらない |
| `multiprocessing.set_start_method("fork")` に戻す | 起動費用は消えるが、FastAPI + torch のマルチスレッドプロセスから fork するのは 3.14 が既定を変えた理由そのもの。デッドロックを買うことになる |
