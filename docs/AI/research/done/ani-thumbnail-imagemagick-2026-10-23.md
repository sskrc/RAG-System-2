# `.ani` を ImageMagick で読めるか (2026-10-23、段 Y0)

方針は [chat-features-2026-10-22.md](../../plan/open/chat-features-2026-10-22.md) の Y。結果に従った修正は [ani-cursor-preview-2026-10-23.md](../../prs/ani-cursor-preview-2026-10-23.md)。サムネイルの道を決めるために、dev の ImageMagick で試した。

## 試したこと

- 試しのファイルは自分で作った。RIFF `ACON` に `anih` (36 バイト)・`rate`・`LIST fram` の `icon` × 3 (32×32、32 ビットの BMP の ICO) を入れたもの。もう 1 つは同じ形で、フレームを CUR (型 2) にし、`seq ` を付けたもの。
- dev コンテナの ImageMagick は 7.1.2-18 Q16。

## 結果

- `magick identify test.ani` は `no decode delegate for this image format` で落ちる。
- `magick -list format` に ANI の行は無い。`ICON` のモジュールが持つのは `CUR`・`ICN`・`ICO`・`ICON` だけ。
- ImageMagick は `.ani` を読めない。`media_types` の行を `.cur` と同じ `magick()` にはできない。

## 決めたこと

- サムネイルは、バックエンドに上限付きの小さいパーサを置き、最初のフレームの ICO を `image` クレートの ICO のデコーダに渡す (方針の Y の「読めなければ」の道)。
- 置き場は、`.exe` のアイコンを読む `common::pe_icon` の隣 (fs のクレート)。サムネイルの作り手 (`thumbnail_maker`) が fs の側にあるため。
