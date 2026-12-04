# Web 検索の画像は行を開いたときだけ出す (2026-12-04)

調査は `chat-search-images-on-open-2026-12-04.md` (research)。

- `ToolTraceView.tsx`: 検索の画像の格子を、行を開いたときの中身 (`callBody`) へ移した。画像のある検索は行を開ける。
  閉じているあいだは `<img>` を作らないので、縮小画像はブラウザに届かない。
- `traceTimeline.ts`: 画像のある検索も、ほかの行と同じく折り畳める行 (`isPlainLine`) にした。使わなくなった
  `pictures` の引数を `isPlainLine`・`foldRuns` から消した。
- 試験: `searchThumbnails.test.tsx` を、開く前は画像が無く、開くと格子が出る形にした。
- サーバーが検索のときに縮小画像を取って会話に置くのは、今のまま (ブラウザに外のサイトを読ませないため)。
