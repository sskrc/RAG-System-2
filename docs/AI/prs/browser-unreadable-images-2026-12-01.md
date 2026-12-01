# ブラウザが描けない画像 6 形式をサムネイルと高品質 PNG で見られるようにした (2026-12-01)

方針は `browser-unreadable-images-2026-12-01.md` (plan)、調査は同じ名前の research。

## 変えたこと

### バックエンド (7462303b)

- 形式の表 (`core/src/media_types.rs`) に `hif` (HEIF、`heif` と同じ行) と `wdp` (JPEG XR、`jxr` と同じ行) を足した。
  `Content-Type` は `image/heif`・`image/vnd.ms-photo`、`jxl` は `image/jxl`。
- 族の判定を `media_types::is_heif_extension` (heic・heif・hif) と `is_jpeg_xr_extension` (jxr・wdp) の 2 つにまとめ、
  散らばっていた `"heic" | "heif"`・`== "jxr"` を置き換えた (サムネイル・HEIC の印を書く側と読む側・顔の切り抜き)。
- 自前の復号器の 3 族を `thumbnail::OwnDecoder` (Heif・JpegXr・JpegXl) の 1 つの入口にした。サムネイル・写真のプレビュー・
  顔の切り抜き・高品質 PNG が呼ぶ。
- JPEG XL: Ubuntu の ImageMagick に JXL の coder が無く、`.jxl` は何も出ていなかった。ffmpeg の libjxl で読む
  (`common/jpeg_xl.rs`)。行の `magick` と `coder_for_extension` の `jxl` を外した。
- OpenEXR: EXR の coder は記述子 (`exr:fd:N`) では読めず、`.exr` も何も出ていなかった。変換器の作業場所に写しを置いて
  名前で渡す (`imagemagick::READ_BY_NAME`・`copied_input`)。
- 高品質 PNG: 行に `full_png` を足し (heic・heif・hif・jxr・wdp・jxl・exr・dds)、`photo_derivatives::has_full_png` で
  API の `high_quality_url`・`/high-quality` の道 (415)・ワーカー・巡回・`fresh_…`/`ensure_…` を決める。原寸の PNG は
  `write_full_png` が書く (HEIF は今の `write_heic_primary_png`、JPEG XR・JPEG XL は `OwnDecoder`、EXR・DDS は ImageMagick
  の `-auto-orient -colorspace sRGB`)。設定の鍵・置き場 (`PoolArea::HeicHq`)・道の名前は替えていない。`is_heic_asset`
  (HEIC の印の判定) は広げていない。
- 画面の形式の一覧 (`image`・`heic`・`SERVER_THUMBNAIL_EXTENSIONS`・`richMetadata`・チャットの `fileKind`・`exifRotatableImage`)
  に `wdp`・`hif`。

### 画面 (この文書のコミット)

- `previewMediaSources`: 「高品質を出せるか」を HEIC の拡張子でなく、サーバーが `high_quality_url` を付けたかと設定で決める
  (`canLoadHeicHighQuality` → `canLoadHighQuality`)。`isHeicFile` は使い手が無くなったので消した。
- DDS のビューア (`DdsPreview`・その CSS・`dds` の種類と行・訳の 2 つ) を消した。DDS はほかの 5 形式と同じ `inline-media`
  (写真のプレビュー・情報・「高品質版を読み込む」) に乗る。
- 設定の語: 「ブラウザで開けない画像 (HEIC・JPEG XR・JPEG XL・EXR・DDS) の高品質PNGを生成」。`10-settings.sh` と
  `settings-reference.toml` の説明も同じに。

## 確かめたこと

- `converter_media_tests::the_pictures_the_browser_cannot_draw_have_a_thumbnail_and_a_full_png`: 6 形式の見本 (JxrEncApp・
  ffmpeg の libaom と libjxl・ImageMagick で作る) を実物の復号器にかけ、全体のサムネイル (縦横比) と原寸の PNG (64x48) が
  できること、PNG の明るさが元と各色 24 以内 (EXR の線形の光も sRGB に戻る) であることを見る。この機ではどれも飛ばされずに通った。
  root でないので、変換器は別の利用者にならない (記述子と写しの道は通るが、別の利用者の権限は見ていない)。
- `api::photos::tests::the_full_png_is_offered_for_the_pictures_the_browser_cannot_draw`: 8 形式で `high_quality_url` が付くか
  (jpg だけ付かない)、道が 404 (未作成)・415 (jpg)・200 (作ったあと) を返し、設定を切ると作ったものも 404 になること。
- `media_types`: `hif`/`wdp` の行が `heif`/`jxr` と同じ・族の判定・`full_png` の行の一覧。`imagemagick`: EXR の入力は写し。
  `thumbnail`: `OwnDecoder::of`。
- `cargo test -p rag-core --lib` 331 件通る。`cargo test -p fs --lib` は 1,667 件通り、落ちる 3 件は並行の view_file の作業
  (`view_page.rs` の層・`FILES` の一覧・`proxy-routes.json`) のもので、この変更と無関係。`cargo clippy -p fs -p rag-core --all-targets`
  は警告なし。
- 画面: vitest 455 ファイル 3,937 件、`tsc -p tsconfig.app.json`、変えたファイルの eslint が通る。e2e (`vwa-dds`) は流していない
  (見るのは `/thumbnail` の img で、inline-media でも同じはず)。

## 入れたあと

- dev・demo でバックエンドと画面を入れ替えて起動し直す。起動時の木の歩きで `.wdp`・`.hif` が写真の記録になる。
- 既にある `.jxl`・`.exr` のサムネイルは「作れなかった」印 (`<サムネイル>.nothumb`、7 日) が切れるまで作り直されない。
- インストーラは変えていない。要るもの (ffmpeg の libjxl・libjxr-tools・heif-thumbnailer・ImageMagick の EXR) は今の
  `10-packages.sh` で入り、dev にもある。

## 残したこと

- チャットの画像の写し (`ai_chat/image_copy.rs`) は HEIF と ImageMagick の coder だけを読む。`.jxr`・`.wdp`・`.jxl`・`.exr` は
  モデルに見せる写しが作れない (`.jxl` は前は ImageMagick に渡して失敗していた。今は「写せない」と断る)。`OwnDecoder` と同じ
  入口で読めるが、並行の view_file の作業の場所なので触っていない。
- 変換 (ffmpeg) は JPEG XR を読めない。`.jxr`・`.wdp` の変換は前と同じく失敗する。
- JPEG XR の `.hdp`、HEIF の連続 (`.heics`) は足していない (依頼の外)。
- 高品質 PNG だけが作れない写真 (原寸だけが上限を超える) は、巡回のたびに並べ直される (HEIC は前から。今は 5 形式も)。
  `browser-unreadable-images-remaining-2026-12-01.md` (research、open) に分け、直し方は利用者に決めてもらう。
