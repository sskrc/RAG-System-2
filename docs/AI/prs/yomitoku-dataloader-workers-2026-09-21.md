# OCR の認識器を DataLoader ワーカー無しにする (2026-09-21)

調査: [research/done/yomitoku-ocr-slow-2026-09-21.md](../research/done/yomitoku-ocr-slow-2026-09-21.md)
方針: [plan/done/yomitoku-ocr-speedup-2026-09-21.md](../plan/done/yomitoku-ocr-speedup-2026-09-21.md) の段 1

## 変えたもの

`apps/ai-worker/ocr_worker.py` のみ。`DocumentAnalyzer` を作った直後に、PARSeq 認識器の
DataLoader のワーカー数を 0 にする。

```python
def _disable_recognizer_dataloader_workers(analyzer: Any) -> None:
    try:
        analyzer.ocr.recognizer._cfg.data.num_workers = 0
    except AttributeError as error:
        log_info(f"Yomitoku recognizer dataloader workers left at their default: {error}")
```

`_load_on_device` から呼ぶ。属性名が Yomitoku の更新で変わっても OCR 自体は止まらないよう、
`AttributeError` だけ拾ってログに落として続行する (遅くなるだけで壊れはしない)。

`_cfg` は private だが、0.4.1 の公開経路は `configs={"ocr": {"text_recognizer":
{"path_cfg": <yaml>}}}` で、yaml を 1 枚配る必要がある。1 属性のためにファイルを増やしていない。

## なぜ

Python 3.14 から Linux の `multiprocessing` 既定が fork → forkserver に変わり、子プロセスが
親のメモリを継がなくなった。Yomitoku は `__call__` ごとに `DataLoader(num_workers=4)` を
作り直すので、**画像 1 枚ごとに**ワーカー 4 本が `apps/ai-worker/main.py` (fastapi + torch +
transformers + insightface) を import し直していた。切り出しの実処理は 42 行のページで 0.10 秒。
並列化する仕事が最初から無い。

## 実測 (dev / RTX 2060、`rag-index-worker` を止めて計測)

実写真 20 枚 (`/srv/rag-data/files/photo-previews/*.webp`) を `POST /api/ai/ocr` に通した往復時間。
修正の有無をサービス再起動で切り替えて交互に測った。

| 条件 | 20 枚の合計 | 1 枚の中央値 |
| --- | --- | --- |
| 修正前 (3 回) | 175.6 / 182.2 / 169.2 s | 8.35 / 8.45 / 8.28 s |
| 修正後 (4 回) | 12.5 / **5.7** / 26.1 / 12.8 s | 0.28 / **0.27** / 1.36 / 0.34 s |

合成の A4 日本語ページ (42 行) と文字の無い写真:

| 画像 | 修正前 | 修正後 |
| --- | --- | --- |
| 42 行の日本語ページ | 10.44 s | **0.91 s** |
| 文字の無い写真 | 9.49 s | **0.24 s** |

修正前は 3 回とも ±4% に収まる。固定費なので画像の中身にも負荷にも依らない。
修正後のばらつきは、隠れていた実処理がホストの負荷変動を受けるようになったため。

## 出力が変わらないことの確認

同じ画像を num_workers=4 と 0 で通し、`to_json` の結果を比較:

```
num_workers=4: paragraphs=1 words=42 chars=1470 sha256=25e690c25905b1d6
num_workers=0: paragraphs=1 words=42 chars=1470 sha256=25e690c25905b1d6
identical JSON: True
```

実写真 20 枚でも、文字が取れた枚数 (10 枚) と各画像の文字数が修正前後で一致。

## テスト

- ai-worker unittest 89 件パス (skip 1)。`python -m unittest discover -s tests`
- dev の `rag-yomitoku` を再起動して `/api/ai/status` が `device: cuda, status: ready`

## 残り

段 1 のあとの律速は **TextDetector (0.44〜4.70 秒)** に移った。写真によって 10 倍ぶれるので、
CPU 側の後処理が箱の候補数に比例している疑いがある。plan の段 3 に積んだ。
