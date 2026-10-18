# API の経路を型付きの表 1 つにし、応答の型をバックエンドから作るようにした (段 W12、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 W12 (AR-83)。前の段: `architecture-review-video-source-2026-10-18.md`。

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

## 変えたこと (2 つ目: 応答の型)

フロントは、バックエンドの応答を手書きの型で読んでいた。同じ応答を 2〜3 通りに書き、構造体とずれていた。写真の詳細は `photoTypes.ts` と `MediaInfoSheet.tsx` の 2 系統、共有の項目は 3 通り (ダッシュボードの `token: string`、ファイルの欄の `token: string | null`、アルバムの共有)、サービスの状態は 2 つ、ダッシュボードの AI の状態・システムの統計・ディスクの使い方は `useState<any>` だった。

- **`types/api.generated.ts`**: バックエンドの構造体から ts-rs で作る (`api/response_types.rs` の試験が書き、ずれると落ちる。設定・ジョブ・調停役と同じ作り方)。
  - 写真: `PhotoAssetResponse` (行と読む先の URL)・`PhotoAssetFace`・`ManualStatus`・`PhotoAssetDetailResponse`・`PhotoPerson`。
  - 共有: `ShareListing`。バックエンドで 3 つの一覧 (ファイルの・アルバムの・自分の) が `json!` で別々に組んでいた形を、1 つの構造体にした。対象は `kind` (`tree` の `inode_id`・`inode_name`、`album` の `photo_album_id`・`title`)。前はアルバムの名前を `inode_name` に入れ、`inode_id` を null にしていた。
  - ダッシュボード: `ServiceHealthReply` (と `ServiceHealth`・`Reach`)、`QueueStatus` (キューの数・動いている・次・失敗した仕事・調停役)、`SystemStats` (CPU・メモリ・プール・マウントの計測・書き込みの待ち)、`UsageNode`、`AiStatus` (チャットの行・キャプション・埋め込み・文字起こし・起動時の計測。管理者だけの部分は省ける項目)。
- **バックエンドで `json!` を構造体にした**: キューの状況 (`task_queue_store`)・システムの統計 (`api/system.rs`、プールの統計は `storage`)・書き込みの待ちと保持のヒストグラム (`stores/db.rs`。前は種類ごとに `p99_wait_ms_at_most` のような鍵を作っていたので、`p99_ms_at_most` の固定の鍵にした)・サービスの死活の答え・AI の状態 (`ai_chat/status_payload.rs`、チャットの行は `ChatModelRow`)。
- **フロントの手書きの型を消した**: `PhotoAsset` は `PhotoAssetResponse`、`PhotoFace`・`PhotoAssetDetail` は生成した型の名前、`PhotoPerson` は生成した型から選んだ項目 (顔のまとまりを人物として描くときも同じ項目)。`MediaInfoSheet` の `PreviewPhoto*` の 4 つを消し、写真の型を使う。共有の 3 つは `ShareListing` (自分の一覧は token のあるものだけ: `utils/shareLinks.ts`)。ダッシュボードの `any` 3 つ・`QueueStatus`・`ServiceHealthReply`・起動時の計測、チャットの `AiStatus`・`ChatModelOption`、ディスクの地図の節点、マウントの計測は生成した型にした。画面の表示の状態 `ServiceState` は 1 つにした (`Dashboard/serviceState.ts`)。
- `any` を許すファイルの一覧から、もう `any` の無い 11 ファイルを外した。
- e2e の模擬を、新しい形 (`ShareListing`・ヒストグラム・マウントの計測の `measured_at`) にした。

### 残したもの

- AI のサービスが自分について返す `detail` (OCR・顔の状態) と MCP の報告は、外のサービスの JSON をそのまま渡すので `unknown` のまま (ダッシュボードが読む形だけを書いた型で受ける)。
- ここで生成にしたのは、AR-83 が名指しした重複と `any` の応答。ほかの手書きの応答の型は、触るときに同じ作り方で生成に移す。

### 確かめたこと (2 つ目)

- tsc・eslint (警告は 112 → 108)・vitest (205 ファイル・1,856 件。負荷で時間切れになる 5 件は単独で流して通った)・clippy・バックエンドの試験 (1,576 件) が通った。生成の試験は、構造体と `api.generated.ts` がずれると落ちる。
- 画面の台本 (e2e) 4 系統の 43 件が通った。
- 画面の比較 (e2e): 1 つ目はビューアを含む 255 場面、2 つ目はビューア以外の 105 場面で、前の版と差は 0 だった (撮り直しで残った差は、設定の SMB のスクロールバーの表示と、顔のメニューの 0.02 px の位置で、どちらも撮るたびに向きが変わる)。
- e2e の道具が外から止められたとき (`timeout`) に、Chrome が残って CPU を使い続けていた (3 時間・100%)。`lib.mjs` が終わるときと SIGTERM などで、起こした Chrome をすべて止める。
