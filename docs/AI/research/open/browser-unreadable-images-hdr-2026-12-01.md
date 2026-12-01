# .dds と .jxr がサムネイルもプレビューも出ない・変換と高解像度化も効かない (2026-12-01)

利用者の報告 (12-01): dev で `.dds` と `.jxr` のサムネイルもプレビューも出ない。wdp・jxr・dds はメディア変換も効かない。
画像の高解像度化が動くかも確かめてほしい。

前の仕事は `browser-unreadable-images-2026-12-01.md` (research・plan は done、prs)。ここには事実だけを書く。
直し方は同じ名前の plan。

## 1. dev の 2 つのファイル (`/ImageTest/`)

- `cyberpunk2077.jxr` (2.9 MB、1024x768): JPEG XR の **64bppRGBAHalf** (半精度の浮動小数点、リニアの光、Windows の HDR の
  スクリーンショットの形)。アルファは全部 0 (使われていない)。
  - `JxrDecApp -c 9` (24bppRGB) は `*** ERROR: Unsupported format in JPEG XR ***` で断る。8 bit への変換を持たない。
  - この言葉は **stdout** に出る。今のコードは stderr だけを見ていたので、ログは `JxrDecApp failed:` で理由が空だった。
  - `-c` を付けない (元の形式のまま) の TIFF は、image crate が読めない (`Unhandled TIFF sample format 3 for 16 bits`)。
  - `-c 28` (128bppRGBAFloat) の TIFF は image crate が `Rgba32F` として読めるが、**中身が壊れている**: 1 画素おきに
    (0, 0, 0, 1) で、残りの画素も値がずれ、アルファは 0。元の形式のままの TIFF (半精度) は値もアルファ (1.0) も正しい。
    `-c 28` で作った絵は縦の縞になった (12-01 の 1 回目の直しで dev に入れて気づいた)。
- `white-gradation-64bpp-linear.dds` (80 KB): DDS の FourCC が 113 = **`D3DFMT_A16B16G16R16F`** (半精度の浮動小数点の RGBA)。
  - ImageMagick の DDS: `image type not supported` (`dds.c/ReadDDSImage`)。
  - image crate の DDS: 読めない (DXT の圧縮だけ)。
  - ffmpeg の DDS: `Unsupported q[0][0][0] fourcc`。
  - 入っている道具には、この形式を読むものが無い。
  - 中身は 100x100、R は横に 1.0 から 9.95 (SDR の白の 1〜10 倍)、縦には変わらない、アルファ 1.0。1.0 で切ると全部が白になる。

## 2. 手で作った HDR の JPEG XR (浮動小数点の RGB)

- `JxrEncApp` に 32 bit の浮動小数点の RGB の TIFF を渡すと、浮動小数点の JPEG XR ができる。
- `JxrDecApp -c 9` は**黙って真っ黒**を書く (成功を返す)。`-c 28` は断る。元の形式のままの TIFF は image crate が `Rgb32F` として読める。
- よって「`-c 9` が断ったら別の道」だけでは足りない (黙って黒くなる形式がある)。

## 3. メディア変換

- エクスプローラの変換の job (`user_jobs/conversion.rs`) は、元のファイルをそのまま ffmpeg に読ませる。
  ffmpeg は JPEG XR を読まず、浮動小数点の DDS も読まない。
- チャットの `ffmpeg_convert` (`ai_chat/turns/media.rs`) も同じく元のファイルを ffmpeg に渡す。

## 4. 高解像度化

- エクスプローラの高解像度化の job (`user_jobs/upscale.rs`) は、元を PNG にしてから AI-Router に送る。読み取りは
  image crate (パーサの補助) → ImageMagick の順で、JxrDecApp・heif-thumbnailer・ffmpeg (JXL) の道を通らない。
- 形式の表 (`media_types`) で `upscale_in` (高解像度化に渡せる) が付いていないもの: jxr・wdp・dds・jxl・exr。
  画面は `GET /api/fs/jobs/capabilities` の `supported_input_extensions` で、高解像度化を出すかを決める。
- チャットの `image_upscale` は、会話のファイルをそのまま AI-Router に送る。AI-Router は HEIF も JPEG XR も読まない。
- dev では高解像度化が有効 (`image_upscale_enabled: true`)。
