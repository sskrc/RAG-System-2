# 高品質 PNG だけが作れない写真は、巡回のたびに並べ直される (2026-12-01)

`browser-unreadable-images-2026-12-01.md` (research、done) の 6 の残り。そちらの修正 (高品質 PNG を HEIC 以外にも作る) は
入ったが、この点は直していない。直し方は利用者が決める。

## 事実

- 写真のプレビューのワーカー (`photo_preview_worker::generate_for_asset`) は、高品質 PNG
  (`ensure_cached_photo_heic_high_quality`) の失敗をログに書くだけで、写真の記録の状態 (`derivative_status`) は変えない。
- 巡回 (`needs_derivatives`) は、状態が `error` のときだけ間 (`RECONCILE_ERROR_RETRY_AFTER`) を置く。高品質 PNG が無い写真は、
  状態が `ready` でも毎回並べ直す (1 回の巡回で並べる数には上限がある)。
- プレビュー (webp、最大辺で縮小) と高品質 PNG (原寸) は同じ復号器で作るので、壊れたファイルはふつうプレビューも失敗して
  `error` になり、間が置かれる。プレビューは作れて高品質 PNG だけが作れないのは、原寸だけが上限を超える場合:
  - どの形式も: 作る前の空きの見積もり `HEIC_PNG_ROOM` (256 MB) が取れない。
  - HEIF: heif-thumbnailer の PNG の読み戻し (1 GB)。
  - JPEG XL: ffmpeg の PNG を標準出力で受けるので、`DEFAULT_STDOUT_MAX` (256 MB) を超える原寸の PNG は作れない
    (`jpeg_xl::decode_png`)。HEIF の作業場所のファイル (1 GB) より低い。
  - JPEG XR: JxrDecApp の TIFF の読み戻し (1 GB) と、image クレートの上限 (一辺 32K・512 MiB)。
- 前は HEIC だけがこの道を通った。2026-12-01 から JPEG XR・JPEG XL・EXR・DDS も通る。

**2026-12-28**: A と B を両方入れた (`photo-full-png-retry-2026-12-28.md`)。

## 決めること (案)

- A. 高品質 PNG の失敗を記録し (写真の記録の列か、印のファイル)、プレビューと同じ間を置く。
- B. JPEG XL の原寸の PNG を標準出力でなく作業ファイルへ書かせ (`ffmpeg_output`)、上限を HEIF と揃える。
- どちらも行わない (今の HEIC と同じ振る舞いのまま)。
