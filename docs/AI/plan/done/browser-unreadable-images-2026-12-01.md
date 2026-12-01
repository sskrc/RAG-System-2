# ブラウザが描けない画像 6 形式を、サムネイルと高品質 PNG で見られるようにする (2026-12-01)

調査は `browser-unreadable-images-2026-12-01.md` (research)。修正の記録は同じ名前の prs。

## 目標

- `wdp`・`jxr`・`exr`・`hif`・`jxl`・`dds` を、エクスプローラのプレビューで画像として見られる。ブラウザが描けないので、
  サーバーが作った絵 (写真のプレビューの webp、それが無ければ全体のサムネイル) で出す。
- 「元を読み込む」で、HEIC と同じ道の原寸の PNG (高品質 PNG) を出す。設定 `photo_heic_high_quality_enabled` が切れていれば
  作らない・出さない (HEIC と同じ)。
- 新しい道は作らない。高品質 PNG は今の HEIC の道 (ワーカーの `ensure_cached_…`・`PoolArea::HeicHq`・`/high-quality`) を広げる。

## 決め

### A. 形式の表に 2 行足し、族の判定を 1 か所にする

- `hif` は `heif` と同じ行 (`photo`・`convert`・`magick`・`rotate`・`upscale`)。heif-thumbnailer・exiftool・ImageMagick の
  `heic` の coder が読む (research 3)。
- `wdp` は `jxr` と同じ行。JxrDecApp が読む。
- `"heic" | "heif"` と `== "jxr"` の散らばった判定を、`media_types::is_heif_extension` (heic・heif・hif) と
  `media_types::is_jpeg_xr_extension` (jxr・wdp) にまとめる。HEIC の印を書く側と読む側も同じ判定にする (research 4)。

### B. JPEG XL は ffmpeg (libjxl) で読む

- Ubuntu の ImageMagick には JXL の coder が無く、apt で足せるものも無い (research 2)。インストーラが入れている ffmpeg には
  libjxl の復号器があり、取り込みの demuxer の表も `jpegxl_pipe` を通す。だから JXL は ffmpeg で読む。
  - 行から `magick` を外し、`imagemagick::coder_for_extension` から `jxl` を消す (読めない coder を名乗らない)。
  - 別案 (取らなかった): libjxl-tools の `djxl` を入れる (インストーラに 1 行足す、root の操作)。ffmpeg で足りるので要らない。
    利用者が djxl を望むなら替えられる。
- 復号は `jpeg_xl::decode_png` の 1 つで、サムネイル・写真のプレビュー・顔の切り抜き・高品質 PNG が呼ぶ。`thumbnail.rs` に
  置けないのは、JxrDecApp の `-i` があるファイルでは ffmpeg を組み立てない決まり (`no_media_command_bypasses_the_input_guard`)
  のため。

### B2. OpenEXR は ImageMagick に作業場所の写しで渡す

- EXR の coder は名前の付いたファイルしか読めず、記述子 (`exr:fd:N`) では失敗する (research 2b)。heif-thumbnailer・JxrDecApp と
  同じく、変換器の作業場所に写し (`input.exr`) を置いて名前で渡す (`imagemagick::READ_BY_NAME`)。`imagemagick::run` の中で
  決めるので、サムネイル・プレビュー・顔・高品質 PNG のどれも同じ道になる。
- 取らなかった案: `/dev/fd/N` で渡す (変換器の利用者は開き直せない)、ffmpeg の EXR 復号器 (線形の光を sRGB にする
  `-apply_trc` を自前で付けることになり、ImageMagick の色の扱いと 2 つになる)。

### C. 自前の復号器で読む 3 族を 1 つの入口にする

`thumbnail::OwnDecoder` (Heif・JpegXr・JpegXl) を足し、拡張子から族を引いて PNG を返す。サムネイル・写真のプレビュー・
顔の切り抜き・高品質 PNG の 4 か所の枝が、族ごとの if を並べずにこれを呼ぶ。

### D. 高品質 PNG を 6 形式 (と HEIC) に広げる

- 形式の表の行に `full_png` (ブラウザが描けず、設定が入っていれば原寸の PNG を作る) を足す: heic・heif・hif・jxr・wdp・jxl・exr・dds。
- `is_heic_asset` は HEIC の印の判定に使われているので広げない。高品質 PNG の判定は別の `has_full_png(asset)` にし、
  API の `high_quality_url`・道 (`high_quality_asset` の 415)・ワーカー・巡回 (`needs_derivatives`)・`fresh_…`/`ensure_…` が使う。
- 原寸の PNG の書き手: HEIF は今の `write_heic_primary_png`、JPEG XR と JPEG XL は `OwnDecoder` の PNG、EXR と DDS は ImageMagick
  (`-auto-orient -colorspace sRGB`、作業ファイルへ直接)。
- 設定の鍵 (`photo_heic_high_quality_enabled`)・置き場 (`PoolArea::HeicHq`)・道 (`/high-quality`) の名前は替えない。
  画面の語は「ブラウザで開けない画像 (HEIC・JPEG XR・JPEG XL・EXR・DDS) の高品質PNGを生成」にする。

### E. 画面

- 形式の一覧 (`image`・`heic`・`SERVER_THUMBNAIL_EXTENSIONS`・`richMetadata`・チャットの `fileKind`) に `wdp`・`hif` を足す。
  `exifRotatableImage` に `hif`。
- `previewMediaSources` の「高品質を出せるか」は、HEIC の拡張子でなく、サーバーが `high_quality_url` を付けたか (と設定) で決める。
  一覧はサーバーの表の 1 つになる。
- DDS のビューアの行 (`DdsPreview`) を消し、ほかの 5 形式と同じ `inline-media` (写真のプレビュー・情報・高品質) に乗せる。
  `DdsPreview` は全体のサムネイル (256 の箱) を出すだけだった。

## 段

| 段 | 中身 | 状態 |
| --- | --- | --- |
| 1 | 形式の表に `hif`・`wdp`・`full_png`、族の判定 (A)・JXL を ffmpeg で (B)・EXR を写しで (B2)・`OwnDecoder` (C)、試験 | ✅ |
| 2 | 高品質 PNG を広げる (D)、試験 (設定が切れていれば作らない・404) | ✅ |
| 3 | 画面 (E)、試験 | ✅ |

## 入れたあと (dev・demo)

- バックエンドと画面を入れ替えて起動し直す。起動時の木の歩きで `.wdp`・`.hif` が写真の記録になる。
- 既にある `.jxl`・`.exr` のサムネイルは「作れなかった」印 (`.nothumb`、7 日) が切れるまで作り直されない。早く出すなら印を消す。
