# HDR の JPEG XR・浮動小数点の DDS を読む・変換と高解像度化も同じ読み取りに (2026-12-01)

調査と方針は `browser-unreadable-images-hdr-2026-12-01.md` (research・plan)。前の仕事は `browser-unreadable-images-2026-12-01.md`。

## 変えたこと (37b20823・01210ad6)

- `common/thumbnail.rs`: JPEG XR は、JxrDecApp に元の形式のまま TIFF を書かせ、image crate か `float_tiff` で読む。どちらも
  読めない形式だけ今までの `-c 9` とアルファ。JxrDecApp の失敗の理由は stdout も読む (今までは空だった)。
  DDS は `OwnDecoder::Dds` (パーサの補助 → ImageMagick)。`decode_image` は浮動小数点の DDS を `dds_float` で読む。
- `common/float_tiff.rs`: 変換器が書いた非圧縮の浮動小数点 (16・32 bit) の TIFF の読み手。JxrDecApp の `-c 28` は中身が壊れる
  (1 画素おきに黒) ので使わない。
- `common/dds_float.rs`: DDS の非圧縮の浮動小数点・16 bit (D3DFMT 36・111〜116、DX10 の DXGI 2・6・10・11・16・34・41・54)。
- `common/linear_light.rs`: リニアの光の絵を sRGB の 8 bit に。白 (1.0) を超える絵は明るさに extended Reinhard
  (白の点は 99.5 パーセンタイル、色の比は保つ)。半精度の読みもここに 1 つ。
- `media_types`: jxr・wdp・dds・jxl・exr に `upscale_in`。
- `user_jobs/conversion.rs`: `full_png` の画像は先に `write_full_png` で PNG にしてから ffmpeg へ (`source_extension` を足した)。
- `user_jobs/upscale.rs`: 入力は `OwnDecoder` を先に。`write_png_for_router` をチャットからも使えるように。
- `ai_chat/turns/media.rs`: チャットの `ffmpeg_convert` も `full_png` の画像は先に PNG に。`image_upscale` は、エクスプローラと
  同じく PNG にしてから AI-Router に送る (今までは会話のファイルをそのまま送っていて、HEIF・JPEG XR などは AI-Router が読めなかった)。

## 確かめたこと

- `converter_media_tests::the_pictures_the_browser_cannot_draw_have_a_thumbnail_and_a_full_png`: jxr・wdp・HDR の jxr・hif・jxl・
  exr・dds・浮動小数点の dds の 8 つの見本で、サムネイル・高品質 PNG・**変換の job (JPEG へ)**・**高解像度化の job (試験用の
  AI-Router に送られた PNG)** が、元の絵と同じ大きさ・色になる。
- `an_hdr_jpeg_xr_is_made_a_picture_a_screen_shows`、`dds_float`・`float_tiff`・`linear_light` の試験。
- dev から写した実物の 2 ファイルを手元で描き、目で確かめた。
- dev (`01210ad6`): 2 つのファイルのサムネイル・プレビュー・高品質 PNG を作り直させ、正しい絵になった。
- fs の全部の試験 (1,680)・rag-core・clippy。

## 確かめていないこと

- dev の画面からの変換と高解像度化 (ログインが要る)。チャットの `ffmpeg_convert`・`image_upscale` は、ターンの中で道具を
  回す試験の仕組みが無く、エクスプローラと同じ関数を呼ぶことだけを確かめた。
