# ファイルの先頭を Range で読む処理を rangeBuffer の 1 つにした (段 W1、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 W1 (AR-88)。

Range でファイルの一部を読む処理が 4 つあった。

| 所 | 使い手 | 読み過ぎない (サーバーが Range を無視したとき) |
| --- | --- | --- |
| `lib/rangeBuffer.ts` | 先頭だけ読むビューア (pcap・FASTQ・EDF など)、parquet | はい |
| `FileExplorer/utils/previewText.ts` | テキストのプレビュー、V86 のディスクの判定 (`fetchHeadBytes`) | はい (写し) |
| `Viewers/Common/MediaInfoPanel.tsx` | 動画と音声の情報 | はい (写し) |
| `Viewers/Code/BinaryPreview.tsx` | 16 進と逆アセンブル | いいえ (axios で本文を全部受け取る) |

`rangeBuffer.ts` は 2026-09 に共通にしたが (PA-211)、先にあった 3 つは移していなかった。416 の扱いと総サイズの読み方が少しずつ違い、直すときは 4 か所を揃える必要があった。

BinaryPreview には不具合もあった。続きを読むとき (16 進の画面を下へ送る)、答えをそのまま手元のバイトの後ろに足していた。Range を無視するサーバーは 200 で先頭から全部を返すので、ファイルの頭がデータの途中にもう一度入った。

## 変えたこと

- `lib/rangeBuffer.ts` が `readRange(url, start, end)` を公開する。
  - 返すのは、読んだバイト・ファイルのどこから始まるか (Range を無視されたら 0)・総サイズ (分かれば)・後ろがもう無いか。
  - 本文は、頼んだ分を超えて受け取らない。
  - `joinRange(before, read, limit)` は、手元のバイトに続きを足す。先頭から返された答えは、それだけでファイルの頭からのデータなので、足さずに置き換える。
- 写しを消した。
  - previewText の `parseContentRangeTotal`・`readBoundedBody`・`readRange`・`fetchHeadBytes`
  - MediaInfoPanel の `fetchHead`
  - BinaryPreview の axios の Range と `concatUint8Arrays`・`parseContentRangeTotal`
- 置き換え先:
  - テキストのプレビュー: `readRange` と `joinRange`
  - V86 と MediaInfoPanel: `fetchHead`
  - BinaryPreview: `readRange` と `joinRange`。続きの答えが先頭からなら、それをデータにする。総サイズは答えの `totalBytes`、分からなければ後ろが無いときの長さ。
- ESLint: `Range` のヘッダを書けるのは `lib/rangeBuffer.ts` だけにした。見るのは、オブジェクトのキー `Range` (と文字列の `'range'`) と、`headers.set('Range', …)` である。`/api/` の規則と同じ項目に並べ、rangeBuffer の分だけは別の項目で同じ規則から Range を抜いた (同じファイルに 2 つ目の項目を置くと、前の項目を置き換えるため)。
- 回線の速さの測定 (`UserProvider`) も `Range: bytes=0-102399` を付けていた。測る先 (`system/speed-test`) はいつも 100 KB 全部を返すので、意味の無いヘッダとして外した。

## 確かめたこと

- tsc・eslint が通った。
- 足した試験 (`rangeBuffer.test.ts`):
  - 続きは前のバイトの後ろに足す。
  - Range を無視するサーバーの先頭からの答えは、置き換える (頭が 2 回入らない)。
  - ファイルの終わりより後は 0 バイトで終わる (416)。
  - 総サイズの読み方の試験は、previewText から移した。
- previewText と rangeBuffer の試験 41 件が通った。規則は、Range を書く 3 つの形を止め、`range` という普通のキーは止めなかった。
- 画面の比較 (e2e): HEAD と比べ、先頭を読むビューアと動画とダッシュボードの 12 場面で差は 0 だった。16 進・逆アセンブル・gzip の 2 つ・V86 の 2 つ・Markdown・コード・動画の 3 つ・ダッシュボードである。
