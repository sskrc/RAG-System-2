# ビューアの登録表を defineViewer で型付きにした (段 W2、2026-10-18)

方針: [architecture-review-2026-10-16.md](../plan/done/architecture-review-2026-10-16.md) の段 W2 (AR-87)。前提の段 E1 (`frontend-dead-wiring-2026-10-18.md`) で、描かれない `'video-native'` の行は消えていた。

ビューアの登録表 (`Viewers/Registry.tsx`) の契約は `any` だった。

- `component: React.LazyExoticComponent<React.FC<any>>`
- `propsMapper: (common: any) => any`

ビューアの props の名前を変えても、行の誤りはコンパイルで見つからない。65 行のうち、全部が `fileUuid: c.actualFileUuid` を書き、ほとんどが `filename` と `shareToken` も書いていた。sqlite だけは `uuid` という名前で受けていた。オーバーレイは中身に 21 個のキーを渡していた (`PreviewViewerContext`)。そのうち 8 個を読むのは、消えた `'video-native'` の行だけだった。

## 変えたこと

- `defineViewer(row)` で行を作る。型は行のコンポーネント (遅延読み込み) から決まる。
  - どのビューアにも渡すもの (`ViewerFileProps`: `fileUuid`・`filename`・`shareToken`・`shareParentUuid`) は、`resolveViewerProps` が渡す。行には書かない。
  - 行の `props` は、コンポーネントの props のうち共通のもの以外を返す。`props` の型はコンポーネントから推論する。
    - コンポーネントが必須の props を持つなら、`props` は必須になる。
    - 型の違う値を返すと、コンパイルが通らない。
  - コンポーネントが共通の props を違う型で受けるときも、コンパイルが通らない (`TakesFileProps`)。
  - `any` を使わずに書いた。遅延読み込みの部品は `_result` から props を取り出す。
- 行に書く `props` は 11 行だけになった。
  - `fileSize`: ファイルの大きさ。parquet・netron の 2 つ・v86
  - `saving`: 読み取り専用・変更の知らせ・保存の登録。MusicXML・Scratch
  - 親のフォルダ: KiCad・EDA の回路図
  - 読み取り専用: Office・draw.io
- sqlite のビューア (`DatabasePreview`) は、ほかと同じく `fileUuid` で受ける。
- 中身に渡すもの (`PreviewViewerContext`) を、行が読む 9 個にした。ファイルと大きさ (`fileSizeBytes`)、共有か、保存の 2 つの関数である。`richMetadata`・写真のプレビューの URL・「元を読み込む」の 6 つは、行が読まないので外した。
- 一度しか使わない `ViewerProps` の型を消し、MusicXML は自分の props を `ViewerFileProps` に足して書く。
- `any` の基準 (`eslint.any-baseline.json`) から、`Registry.tsx`・`DatabasePreview.tsx`・`MusicXmlViewer.tsx` を外した (残っていた 2 つの `any` も直した)。

## 確かめたこと

- tsc・eslint・vitest が通った。エクスプローラの試験 1,111 件。
- 型の検査が効くことは、小さな試しのファイルで確かめてから消した。
  - 必須の props を書かない行が通らない。
  - 型の違う props が通らない。
  - 遅延でない部品が通らない。
- 画面の比較 (e2e): 前の版と比べ、ビューアの 158 場面のうち 157 場面で差は 0 だった。残りの draw.io の 1 場面は、前の版でも同じく開けない (diagrams.net がヘッドレスの Chrome を断る)。

## 画面の台本の直し

比べる途中で、台本の側の 3 つの誤りが見つかったので直した。

- 文字起こしの模擬が、古いパス (`/api/fs/ai/transcript/<uuid>`) で答えていた。フロントは段 H6a から `files/<uuid>/transcript` を読むので、音声の文字起こしの場面は、前の版でも開けなかった。
- 平文の HTTP でのトラッカーの場面は、`serve.mjs` が 127.0.0.1 で配るため、ブラウザが安全な文脈として扱い、見たい画面にならなかった。場面に `init` (ページより先に流すスクリプト) を足し、`isSecureContext` を偽にした。
- 並べて流すと、Chrome が 15 秒で立ち上がらないことがあり、そのたびに流し全体が止まっていた。30 秒待って、だめなら起こし直す (3 回まで)。
