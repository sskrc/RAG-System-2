# `.ani` の写真のプレビューが「失敗」のまま赤い再試行ボタンが消えない (2026-10-24)

前の実装: [ani-cursor-preview-2026-10-23.md](ani-cursor-preview-2026-10-23.md)。

## 起きていたこと

フォトの一覧で `.ani` のサムネイルは出るのに、タイルの右上に赤い再試行ボタン (`PreviewDerivativeBadge`、プレビューの状態が `error`) が付いたままになる。押しても直らない。

## 原因

`generate_photo_preview_file` は、HEIC・JXR・SVG 以外の画像を全部 ImageMagick に渡す。ImageMagick は ANI を読めず (ani-thumbnail-imagemagick-2026-10-23.md)、毎回「No ImageMagick coder reads .ani files」で失敗して `derivative_status = error` になる。10-23 の実装はサムネイル (`thumbnail_maker`) だけを `.ani` 用にして、写真のプレビューの派生物を落としていた。

## 直したこと

`photo_derivatives.rs` の画像の分岐に `ani` を足した。サムネイルと同じ `ani_cursor::first_frame` で最初に見せるフレームを読み、WebP にして書く。

## 検証

- `cargo check -p fs --lib` が通った。

## 実機で確かめていないこと

- dev のバックエンドは差し替えていない。デプロイのあと、`error` のまま残っている `.ani` のタイルは、赤いボタンを押すか、ワーカーの再試行 (`error_retry_due`) を待てば `ready` になるはず。
