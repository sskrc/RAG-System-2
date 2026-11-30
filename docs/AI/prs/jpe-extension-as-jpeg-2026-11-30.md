# `.jpe` を JPEG として扱う (2026-11-30)

利用者の指示 (11-30): 「`.jpe` も正式な JPEG の拡張子とのことなので、JPEG と同等に扱うように」。`.jpe` は `image/jpeg` に
登録された 3 つ目の拡張子 (`.jpg`・`.jpeg`・`.jpe`)。

## 変えたこと

- バックエンドの形式の表 (`core/src/media_types.rs`): `image("jpe")` の行を `.jpeg` と同じ能力 (写真・変換・ブラウザで表示・
  回転・高解像度化) で足した。これで写真の取り込み・サムネイル・プレビュー・EXIF の回転の対象になる。型の上書きも
  `"jpg" | "jpeg" | "jpe" | "jfif" => "image/jpeg"`。ImageMagick の coder は前から `jpe` を `jpeg` にしていた
  (`imagemagick.rs`、試験の並びに足した)。
- チャットのコードの実行 (`code_sandbox.rs`) の型。
- 画面: `fileExtensions.ts` (画像・EXIF の回転・ブラウザで表示・サーバーのサムネイル)・`chat/ui/fileKind.ts`・
  `chatAttachments.ts` (添付の画像・型・描ける画像)・`blobType.ts`・`richMetadata.ts`・`EpubPreview.tsx`・
  `ComicViewer.tsx`・`EmbeddedImagePreview.tsx`・`usdParse.ts`・`StorageTreemap.tsx`。
- 文書: `docs/frontend-preview.md` の画像の拡張子の列。

変換の出力の名前 (`jpg`) は変えていない。`.jpe` で書き出すことはしない。

## 確かめたこと

- `cargo test -p rag-core --lib media_types` 13 件、`cargo test -p fs --lib -- imagemagick media_types photo thumbnail` 211 件、
  `cargo test -p ai-harness --lib code_sandbox` 25 件。
- 画面: `tsc` 0 件、vitest 全体 3,934 件のうち落ちたのは 3 件。1 件は S3 の取りこぼし (別のコミットで直した)、2 件
  (`scoreViewFailure.test.tsx`) は単独なら通る (負荷の下の時間)。
- 実際の `.jpe` のファイルでは見ていない。
