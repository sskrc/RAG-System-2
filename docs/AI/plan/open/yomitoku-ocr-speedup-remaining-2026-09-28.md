# OCR を速くする — 残り (2026-09-28)

元の計画: [yomitoku-ocr-speedup-2026-09-21.md](../done/yomitoku-ocr-speedup-2026-09-21.md) (段 1 の DataLoader のワーカー無し化は 2026-09-21 に実施、1 枚 8.35 秒 → 0.27 秒)。
方針 (エンジンは Yomitoku のまま) と「採らない案」はそちらにある。ここには段 2〜6 だけを移した。
調査: [yomitoku-ocr-slow-remaining-2026-09-28.md](../../research/open/yomitoku-ocr-slow-remaining-2026-09-28.md)。

2026-09-28 の時点で、段 2〜6 はどれもコードに入っていない。段 2〜4 は「段 1 のあとで測り直してから決める」としていたが、測り直した記録はまだ無い
(`ocr_worker.py` の最後のコミットは段 1 の 0f99c8d)。

---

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

- [ ] `ocr_image_payload` の結果に所要ミリ秒を足し、`log_index_event` に出す。
      今は `OcrOutcome` (`rag_index_worker/ocr.rs`) に時間の欄が無く、OCR の経路は `log_index_event` を呼ばない。
      同じことをしている先例は、キャプション (`ollama.rs` の `duration_ms`) と whisper (`ingestion.rs`)
- [ ] ダッシュボードのベンチマークカードに 1 枚あたりの OCR 時間を出すかは、出してから決める

## 段 6. (別件・大きい) venv の Python を 3.13 に下げて Yomitoku を 0.15 系へ

今の 0.4.1 は Python 3.14 が原因の上限。下げれば `lite` モデル・ONNX 推論経路・PDF 入力が
使えるようになる。ただし **Ubuntu 26.04 の apt に python3.13 は無い** ので、deadsnakes か
uv の管理する standalone build を持ち込むことになり、`async-setup.sh` の venv 生成と
`requirements.lock` の作り方に手が入る。段 1〜5 とは費用が桁違いなので、**段 1 を入れて
なお足りないときに初めて検討する**。

- [ ] 段 2〜5 の後の実測を見て、着手するかを決める

## 進捗

| 段 | 内容 | 状態 |
| --- | --- | --- |
| 2 | 認識器の forward を fp16 に | ⬜ 段 1 のあとで測り直してから判断 |
| 3 | TextDetector の計測 | ⬜ |
| 4 | AR デコードの上限 | ⬜ 段 1 のあとで測り直してから判断 |
| 5 | 1 枚あたりの OCR 時間を索引イベントに残す | ⬜ |
| 6 | venv を Python 3.13 にして Yomitoku 0.15 系へ | ⬜ 段 2〜5 の後に判断 |
