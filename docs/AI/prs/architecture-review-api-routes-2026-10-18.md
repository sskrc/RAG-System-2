# API の経路を型付きの表 1 つにし、応答の型をバックエンドから作るようにした (段 W12、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 W12 (AR-83)。前の段: `architecture-review-video-source-2026-10-18.md`。

「API のパスは `paths.ts` の 1 か所」は成り立っていなかった。

- 名前付きの組み立て関数は 26 個で、本番の呼び出しは 28 件 (10 個はテストだけが使っていた)。
- 自由なパスを受ける逃げ道 (`api.fs('…')`・`fsPath`・`api.public`・`api.setup`・`api.file(uuid, 'sub')`) が lib/api の外に 150 件あまり、写真の画面は `${apiBasePath}/…` で 60 件あまりを組み立てていた。`files/{uuid}` は 9 ファイルに書かれていた。
- ESLint が禁じていたのは `/api/` で始まるリテラルだけで、経路を改名すると文字列を探して直すしかなかった。

## 変えたこと (1 つ目: 経路の表)

- **`lib/api/routes.ts` の `routes`**: フロントが呼ぶ経路 125 個を、どこに載っているか (mount)・Rust のルーターが書くとおりのパス (`:name` も同じ名前)・呼ぶメソッドの行にした。
  - mount は `fs` (`/api/fs`)・`shared` (持ち主の `/api/fs` と、共有の訪問者の `/api/v1/public/shares/:token`。ファイル・写真・ダウンロードの経路)・`public`・`setup`・`root` (サインイン・OAuth・WOPI)。
  - URL は `apiUrl(routes.x, パラメータ, { query, share })` だけで作る。パラメータは型で決まり (パスの `:name` から作る)、値はここで encode する。`share` は `shared` の行にしか渡せない。
- **逃げ道を消した**: `api.fs`・`api.public`・`api.setup`・`api.fsBase`・`api.publicBase`・`fsPath`・`publicPath`・`setupPath`・`api.file`・`api.download`・`api.photosRoot`・名前付きの関数をすべて消した。表に無い経路は呼べない (型で通らない)。`paths.ts` には API でない公開ページのリンクだけが残る。
- **呼び出しを移した** (80 ファイルあまり): 
  - クエリをパスに書いていた所 (`logs?limit=…`・`pages?inode_id=…`・`editor/ws?client_id=…`・`fs/upload/chunk/…?index=…`) は `query` にした。
  - 写真の画面は `apiBasePath` の文字列の代わりに共有のトークン (`shareToken`) を渡し、共有で読める経路だけが `share` を受ける。アルバム・人物のグループ・プレビューの再生成は持ち主だけの経路なので、トークンの配線を外した。
  - ファイルのプレビューの顔の操作 (`usePreviewFaceActions`) は、写真の根の文字列を受けずに表の行で呼ぶ。
- **契約のテスト** (`apiRoutes.contract.test.ts`) を表に向けた: 行ごとに、載っている根 (共有の行は 2 つ) の下に同じパスの `.route(…)` があり、行のメソッドをバックエンドが受けることを確かめる (axum のハンドラの `get(..).post(..)` を読む)。同じ経路を 2 つの名前で持たない。どこからも呼ばれない行を残さない (この試験で、移したときに `jobs/capabilities` と `jobs/events` を `jobs/:job_id` に当てていた 2 か所が見つかった)。
- **ESLint**: `apiUrl(…) + …` を禁じた (組み立てた URL にパスを足すと、表に無い経路になる)。`/api/` のリテラルの禁止は続き、`fileUrls.ts` の例外は要らなくなった。

### 確かめたこと (1 つ目)

- tsc・eslint・vitest (205 ファイル・1,856 件) が通った。`routes.test.ts` (根・パラメータの encode・共有の根・クエリ・公開ページ) と、表に向けた契約のテストを足した。
- 画面の台本 (e2e) 4 系統の 43 件が通った (経路の模擬は URL で答えるので、組み立てを誤れば落ちる)。
