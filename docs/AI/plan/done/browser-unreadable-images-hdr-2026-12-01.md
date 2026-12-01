# HDR の JPEG XR・浮動小数点の DDS を読み、変換と高解像度化も同じ読み取りに通す (2026-12-01)

状態: 済み (2026-12-01 に利用者が解決を確かめた)。記録は `prs/browser-unreadable-images-hdr-2026-12-01.md`。

調査は `browser-unreadable-images-hdr-2026-12-01.md` (research)。前の仕事は `browser-unreadable-images-2026-12-01.md`。

## 決め

- **JPEG XR:** JxrDecApp に、まず元の形式のまま TIFF を書かせ、image crate か、浮動小数点 (16・32 bit) の TIFF の小さな読み手
  (`common/float_tiff.rs`、変換器が書いた非圧縮の TIFF だけ) で読む。どちらも読めない形式 (固定小数点・RGBE・CMYK・565) は
  今までの `-c 9` とアルファの 2 回。`-c 28` は中身が壊れるので使わない。失敗の言葉は stdout も読む。
- **リニアの光の絵** (`common/linear_light.rs`): 1.0 を SDR の白とする。明るさが白を超えない絵は、各色を 0〜1 に切って sRGB の曲線で
  8 bit に。超える絵 (HDR) は、明るさに extended Reinhard をかけてから (白の点は明るさの 99.5 パーセンタイル、色の比は保つ)。
  1.0 で切るだけでは、白の 1〜10 倍のグラデーションが全部白になるため。
  (1 回目の直しで入れた「アルファが全部 0 ならアルファ無し」は、壊れた `-c 28` の出力を読み違えたもので、取り下げた。)
- **DDS:** 非圧縮の浮動小数点と 16 bit の形式 (D3DFMT の 36・111〜116、DX10 の DXGI の 2・6・10・11・16・34・41・54) を
  自前で読む (`common/dds_float.rs`)。`thumbnail::decode_image` から呼ぶので、他人のファイルは今までどおりパーサの補助
  (`rag_parse`、別の利用者) の中で読まれる。DDS は `OwnDecoder::Dds` にし、サムネイル・プレビュー・高品質 PNG の全部が
  パーサの補助 → ImageMagick の順に読む。
- **変換:** 形式の表で `full_png` の画像 (ブラウザも ffmpeg も素直に読めないもの) は、先に高品質 PNG と同じ
  `photo_derivatives::write_full_png` で PNG にしてから ffmpeg に渡す。エクスプローラの job とチャットの `ffmpeg_convert` の両方。
- **高解像度化:** jxr・wdp・dds・jxl・exr に `upscale_in` を付ける。入力の読み取りは `OwnDecoder` を先に使う。
  チャットの `image_upscale` も、エクスプローラと同じ `write_png_for_router` で PNG にしてから送る。

## 段

| # | すること | 状態 |
| --- | --- | --- |
| H1 | JPEG XR: 元の形式 → `-c 28` → `-c 9` の順、浮動小数点は sRGB に、失敗の言葉は stdout も | ✅ `an_hdr_jpeg_xr_is_made_a_picture_a_screen_shows`。dev の実物は H6 |
| H2 | DDS: 浮動小数点・16 bit の非圧縮を読む (`dds_float`)、`OwnDecoder::Dds` | ✅ `dds_float` の試験 |
| H3 | 変換: `full_png` の画像は先に PNG にする (エクスプローラの job・チャットの `ffmpeg_convert`) | ✅ エクスプローラの job は 8 種類の見本で試験。チャットの道具は試験の仕組みが無く、dev で確かめる (H6) |
| H4 | 高解像度化: `upscale_in` を足し、入力は `OwnDecoder` を先に。チャットの `image_upscale` も PNG にしてから送る | ✅ エクスプローラの job は 8 種類の見本で試験 (試験用の AI-Router に送られた PNG を見る)。チャットは H6 |
| H5 | 試験: 6 形式の試験に HDR の JPEG XR と浮動小数点の DDS を足し、各見本で変換の job と高解像度化の job を通す | ✅ |
| H7 | `-c 28` をやめて元の形式の TIFF を自前で読む (`float_tiff`)・明るさが白を超える絵のトーンマッピング | ✅ dev から写した実物の 2 ファイルを手元で描いて目で確かめた (JXR は場面全体、DDS は 188〜255 のグラデーション)・`float_tiff` と `linear_light` の試験 |
| H6 | dev に入れ、dev の 2 つのファイルのサムネイル・プレビュー・高品質・変換・高解像度化を確かめる | ✅ 2026-12-01 利用者が「dds・jxr 関係は解決した」と言って閉じた。それまでの経過: `01210ad6` を dev に入れ、2 つのファイルの古い派生物を消して作り直させた。サムネイル・プレビュー・高品質 PNG は正しい絵 (JXR は場面全体、DDS は 188〜255 のグラデーション)。変換と高解像度化 (エクスプローラ・チャット) を dev の画面から試すのは利用者に頼む (ログインが要る。AI-Router を鍵で直に呼ぶことはしない) |
