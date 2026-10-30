# ZoomablePreviewImage の状態の持ち主を 1 つにした (S2、2026-10-30)

方針 [frontend-state-owners-2026-10-30.md](../plan/open/frontend-state-owners-2026-10-30.md) の S2。調査は [frontend-large-files-2026-10-18.md](../research/open/frontend-large-files-2026-10-18.md) の 2 節。
対象は `apps/frontend-web/src/components/FileExplorer/ZoomablePreviewImage.tsx` だけ。

## 変えたこと

- 拡大と位置の持ち主を `view` (state) 1 つにした。
  - 書く関数は `commitView` 1 つ。ref (`viewRef`) と state を同じ所で書く。ホイールが再描画より速く何度も来るので、ハンドラが読む ref は同期して書く必要がある。
  - 書き手は 6 か所から 1 か所になった。ref を state から写す effect は消した。
  - `zoomRef` と `offsetRef` は `viewRef` に 1 つにした。
- 表示する src と「読めた」を、描画の中の 1 つの式にした。
  - `displaySrc` は state をやめ、props と原寸への切り替えの状態 (`original`) から決める。
  - 「読めた」は、読み終えた src (`loadedSrc`) が `displaySrc` と同じかどうかで決める。src が変われば自動で未読になる。差し替えの effect の 3 つの枝と、`isOriginalLoading` の state は消えた。
  - 原寸の先読みは、effect の後始末で取り消す。先読みを持つ ref (`originalPreloadRef`) と、そのための `eslint-disable` を消した。
- 常に false だった `isSourceSwapping` を消した。
- 回転と「収める」を 1 つの手順 (`fitView` を呼ぶ layout effect) にした。回転の effect と、収める layout effect の実行順に頼る作りだった。
- ファイルごとの初期化は、state は描画中の 1 か所、ref と motion value と長押しの時計は 1 つの effect にまとめた (3 → 2)。
- 寸法の ref (`naturalSizeRef`) と器の大きさの ref (`containerSizeRef`)、角度の ref (`rotationDegreesRef`) の書き手を減らした。
  - `naturalSizeRef` は layout effect 1 つだけが書く。
  - `containerSizeRef` は測る関数だけが書く。
  - `rotationDegreesRef` は消し、`useEffectEvent` で読む。

## 挙動が変わった所 (調査が「推測」とした食い違い)

- 拡大していない画像を回したとき、回し始めの大きさが前の大きさにつながるようになった。
  - 前: 収める layout effect が先に拡大を新しい値にするので、回転の effect が読む「回す前の拡大」が新しい値になり、始めの倍率は 1 だった。回した直後に、画像が新しい向きの大きさで一瞬見えていた。
  - 今: 回す前の拡大と、新しく収める拡大の比が始めの倍率になる。コード中のコメントが言っていたとおり、見える大きさがつながる。
  - 確かめ: `r` を押した直後の回転層の style を、前の版 (`rotate(-64deg)` だけ) と今の版 (`scale(1.22) rotate(-59deg)`) で読んだ。
- 拡大していた画像を回したときの動きは、前と同じ (回す前の拡大が実際の値)。

## 確かめ方

- `tsc -p tsconfig.app.json --noEmit` と、触ったファイルの eslint が通る (新しい `eslint-disable` は無い)。
- e2e の画面の比較 (前 = 着手時の HEAD、後 = 作業ツリー): `image`・`ex-sidebar-photo`・`ex-preview-ocr`・`vwb-gzip-image` を比べた。差はスクロールバーの帯の位置 1 つ (拡大・回転と関係の無い揺れ) だけ。`image` は 1 回目に「preview did not open」で撮れず、撮り直した結果が差 0 だった。
- 台本 `e2e/checks/preview.mjs` が全部通る (`rotate`・`swipe`・`info-after-step` など)。
- `src/components/FileExplorer` の vitest は、`voxParser` と `kicadPcbLayers` の 2 つが時間切れ (今回の変更と関係の無い、同時に流した負荷による時間の揺れ)。

## 残ったこと

- 原寸の読み込みの旗 (`loadOriginalRequested`) の往復は、調査が「写しが 2 つあるわけではない」とした所なので、そのままにした。
- ポインタとマウスの 2 系統のドラッグ手続きは、持ち主が同じなので分けていない。
