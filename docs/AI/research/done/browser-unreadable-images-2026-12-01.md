# ブラウザが描けない画像 6 形式 (wdp・jxr・exr・hif・jxl・dds) のプレビューの今 (2026-12-01)

利用者の依頼: 「wdp・jxr・exr・hif・jxl・dds も Web で閲覧できるように。ブラウザが対応していないので、サムネイルで出す。
『HEIC の高品質 PNG を生成』と同じ経路で、高画質でも見られるように (その設定が切れていれば作らない)」。

この文書は事実だけを書く。直し方は `browser-unreadable-images-2026-12-01.md` (plan)。

## 1. 形式ごとの今

| 拡張子 | 形式 | 形式の表 (`core/src/media_types.rs`) | サムネイル | 写真のプレビュー (webp) | 高品質 PNG | 画面のプレビュー |
| --- | --- | --- | --- | --- | --- | --- |
| `jxr` | JPEG XR | 行あり (`photo`・`convert`) | JxrDecApp で描ける | JxrDecApp で描ける | 作らない (HEIC だけ) | 写真のプレビューかサムネイル |
| `wdp` | JPEG XR (Windows Media Photo の名前) | **行が無い** | 無い | 無い | 無い | 形式を知らない (16 進) |
| `exr` | OpenEXR | 行あり (`magick`) | **描けない** (下の 2b) | **描けない** | 作らない | 描けない画像 |
| `hif` | HEIF (富士フイルムの機の名前) | **行が無い** | 無い | 無い | 無い | 形式を知らない (16 進) |
| `jxl` | JPEG XL | 行あり (`magick`) | **描けない** (下の 2) | **描けない** | 作らない | 描けない画像 |
| `dds` | DirectDraw Surface | 行あり (`photo`・`convert`) | image クレートで描ける (ImageMagick も読める) | 描ける | 作らない | 専用の `DdsPreview` (256 の箱のサムネイルだけ、写真の情報も高品質も無い) |

- 画面は、ブラウザが描けない画像を、写真のプレビュー (`preview_url`、設定の最大辺の webp) が出来ていればそれで、無ければ
  「全体のサムネイル」(`?whole=1`、256 の箱) で出す (`previewMediaSources.ts`)。「元を読み込む」は、HEIC なら高品質 PNG、
  ブラウザが描ける形式なら元のファイル。ほかの形式には「元を読み込む」が出ない。
- 高品質 PNG の道 (HEIC だけ): 設定 `photo_heic_high_quality_enabled` (既定 true、画面の語「HEICの高品質PNGを生成」) が
  入っていると、写真のプレビューのワーカー (`photo_preview_worker::generate_for_asset`) が `ensure_cached_photo_heic_high_quality`
  で原寸の PNG を `PoolArea::HeicHq` に作り、`GET /photos/assets/:id/high-quality` が返す。API の答えの `high_quality_url` は
  `is_heic_asset` のときだけ付く。設定が切れていれば、ワーカーは作らず、道は 404、画面は出さない。設定を変えると作った PNG を
  全部消す (`api/config.rs`)。
- 写真の記録 (`photo_assets`) は形式の表の `photo` の行のファイルにだけできる。高品質 PNG は写真の記録のあるファイルにだけ作る
  (道が写真の id を取る)。

## 2. JPEG XL は ImageMagick で読めない

- 行は `image("jxl").photo().convert().magick()` で、サムネイル・プレビュー・顔の切り抜きは ImageMagick (`jxl:` の coder) に渡す。
- この機 (Ubuntu 26.04) と dev のコンテナの ImageMagick 7.1.2-18 (`imagemagick-7.q16`、`libmagickcore-7.q16-10-extra` も入っている)
  には **JXL の coder が無い** (`magick -list format` に JXL が無く、`magick jxl:s.jxl png:-` は
  `no decode delegate for this image format`)。Ubuntu の ImageMagick は libjxl を付けずに作られている。`-extra` の依存にも libjxl は無い。
  apt で足せる JXL の coder は無い。
- ffmpeg (`/usr/bin/ffmpeg`、インストーラが apt で入れる `ffmpeg`) には `libjxl` の復号器があり、取り込みの demuxer の表
  (`core/src/ffmpeg.rs` の `DEMUXERS`) に `jpegxl_pipe` がある。`-format_whitelist <表> -protocol_whitelist fd -fd 3 -i fd:` で
  見本の `.jxl` を PNG にできた (8,179 バイト)。
- `djxl` (libjxl-tools) はこの機にも dev にも無い。
- 写真のプレビューと顔の切り抜きの ffmpeg への戻り道は `apng`・`avif` だけで、`jxl` は入っていない。
  つまり `.jxl` は今、サムネイルも写真のプレビューも出ない。サムネイルには「作れなかった」印 (7 日で切れる) が付いている。

## 2b. OpenEXR は ImageMagick に記述子で渡すと読めない

- ImageMagick には、ファイルを記述子で渡す (`exr:fd:3`、`imagemagick::input`、SR-44)。EXR の coder は OpenEXR のライブラリで
  名前の付いたファイルを開いて読むので、`fd:3` を開けず `CorruptImage 'Unable to open file for read'`・`unable to open image 'fd:3'`
  で失敗する (この機で `exec 3<s.exr; magick exr:fd:3 png:-` で確かめた)。DDS は `dds:fd:3` で読める。
- `exr:/dev/fd/3` ならこの機では読めたが、`/dev/fd/N` (`/proc/self/fd/N`) を開き直すと中身のファイルの権限をもう一度見る。
  データのファイルは変換器の利用者には読めない (0600) ので、本番の変換器では開けない。
- ffmpeg の `exr` 復号器は記述子で読める (`exr_pipe` は demuxer の表にある)。ただし出力は線形の光のままで、sRGB にするには
  `-apply_trc` が要る。
- つまり `.exr` は今、サムネイルも写真のプレビューも出ない。

## 3. 復号器のある場所

| 復号器 | この機 | dev (`rag-system-dev`) | インストーラ |
| --- | --- | --- | --- |
| JxrDecApp (JPEG XR) | `/usr/bin/JxrDecApp` | あり (`libjxr-tools`) | `setup/container/10-packages.sh` の `libjxr-tools` |
| heif-thumbnailer (HEIF) | あり | あり | 同じ行の `heif-thumbnailer` |
| ImageMagick の EXR (OpenEXR 3.1) | 名前の付いたファイルなら読める (2b) | 同じ | `imagemagick` |
| ImageMagick の DDS | 読める | 読める | 同上。サムネイルは先に image クレートの `dds` が読む |
| ffmpeg の libjxl | あり | あり | `ffmpeg` |

- JxrDecApp は拡張子で形式を決めるので、`decode_jxr_primary_png` は作業場所に `input.jxr` の名前で写して渡している。
  `.wdp` もそのまま同じ道で読める (中身は同じ)。見本の `.wdp` (JxrEncApp で作った `.jxr` の名前を変えたもの) を exiftool は
  `WDP`・`image/vnd.ms-photo` と読んだ。
- heif-thumbnailer は中身で読むので、`.hif` も読める (AVIF の見本の名前を変えたもので確かめた)。exiftool は `.hif` の
  Orientation を書ける (回転の道)。高解像度化 (ImageMagick の `heic` の coder) も同じ coder で読める。
- どれも変換器 (別の利用者・網なし) として動く。保存した中身をこのプロセスの中で別のパーサーに渡す箇所は増えない
  (SC-25)。JxrDecApp の出した TIFF を image クレートで読むのは、変換器の出力であって保存した中身ではない (今のとおり)。

## 4. HEIC の判定が散らばっている

`"heic" | "heif"` と `== "jxr"` の文字の判定が、次の場所にそれぞれ書いてある。`hif`・`wdp` を足すには全部に要る。

- `services/photo_derivatives.rs`: `is_heic_extension`・プレビューの生成・顔の切り抜き
- `common/thumbnail_maker.rs`: サムネイルの描き分け
- `workers/thumbnail_worker.rs`: HEIC の印 (`heic_primary_cache_marker_path`) を書く
- `api/files/download.rs`・`api/photos/preview.rs` (顔の切り抜き): HEIC の印が無いサムネイルを飛ばす
- `common/imagemagick.rs`: coder の表

HEIC の印は「主画像から作ったサムネイル」の印で、書く側と読む側で判定がずれると、そのファイルのサムネイルはずっと
飛ばされる。`is_heic_asset` は `cached_photo_preview_path` でこの印の判定にも使われる。

## 5. 画面の側

- 形式の一覧は `utils/fileExtensions.ts` (`image`・`heic`・`SERVER_THUMBNAIL_EXTENSIONS`)・`richMetadata.ts`・
  `chat/ui/fileKind.ts` に写しがある。`SERVER_THUMBNAIL_EXTENSIONS` は試験 (`serverThumbnailExtensions.test.ts`) が Rust の表と
  突き合わせる。`ROM_SYSTEMS` に `wdp`・`hif` は無い。
- DDS はビューアの表 (`Registry.tsx`) の `dds` の行が取るので、`planPreviewBody` は `inline-media` にならず、写真の記録も
  読まない。だから写真のプレビューも、「元を読み込む」も出ない。ほかの 5 形式は `image` の種類なら `inline-media` に行く。
- 画面の外のファイル (`bytesOnly`、チャットの添付など) は、サムネイルの道が無いので、ブラウザが描けない画像は今も描けない
  (DDS の行は `needsServer` で飛ばされ、同じく `inline-media` に落ちる)。

## 6. 高品質 PNG が作れないときの繰り返し

この節は直していない。残りは `browser-unreadable-images-remaining-2026-12-01.md` (research、open) に分けた。

- ワーカーは高品質 PNG の失敗を書き残すだけで、写真の記録の状態 (`derivative_status`) は変えない。写真のプレビューの
  巡回 (`needs_derivatives`) は、状態が `error` のときだけ間を置き、そうでなければ高品質 PNG が無い写真を毎回並べ直す。
  プレビュー (webp) と高品質 PNG は同じ復号器で作るので、壊れたファイルはふつうプレビューも失敗して `error` になり、間が置かれる。
  プレビューは作れて高品質 PNG だけが作れない場合 (原寸が `HEIC_PNG_ROOM` 256 MB や読み戻しの上限 1 GB を超えるなど) は、
  今の HEIC と同じく巡回のたびに並べ直す。

## 7. EXR の明るさ

ImageMagick は EXR (線形の光) を PNG (sRGB) に書くとき色空間を変換する。sRGB の PNG から作った見本 (赤→青のグラデーション)
を EXR にして PNG に戻すと、画素は元と同じ明るさで返った (`converter_media_tests` の試験で、差は各色 24 以内を見る)。
HDR の 1 を超える値は切り捨てられる (トーンマップはしない)。

## 8. 今あるファイル

- `.jxl`・`.exr` の「作れなかった」印は 7 日で切れ、そのあとの巡回で作り直す。早く出すには印 (サムネイルの隣の `<サムネイル>.nothumb`) を消す。
- `.wdp`・`.hif` は、行を足したあとの起動時の木の歩き (`photo_event_worker` の `PhotoRecovery`) で写真の記録になり、
  サムネイル・プレビュー・高品質 PNG が作られる。
