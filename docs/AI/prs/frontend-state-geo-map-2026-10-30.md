# GeoMapPreview の「全体を収める視点」を派生値 1 つにした (S5、2026-10-30)

方針 [frontend-state-owners-2026-10-30.md](../plan/done/frontend-state-owners-2026-10-30.md) の S5。調査は [frontend-large-files-2026-10-18.md](../research/done/frontend-large-files-2026-10-18.md) の 5 節。
対象は `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GeoMapPreview.tsx`。

## 変えたこと

- `view` は「利用者が動かした視点」だけを持つ。null は「全体を収める」で、`effectiveView` が描画の中で出す。
  - 前は、同じ計算の結果を自動で収める effect が `view` に書き写し、最初の表示では同じ視点で 2 回描いていた。その effect と、effect が手の視点を上書きしないように守っていた 2 つの ref (`manualViewRef`・`autoFitKeyRef`) を消した。
  - 「データに合わせる」ボタン (`fitToData`) は `setView(null)` にした。ズームとパンは `view` を作るだけで、手で動かした旗を立てない。読み込みも `setView(null)` だけで戻る。
  - 動かしていない間は、描画のたびに今の大きさと範囲から収めるので、枠の大きさが変わっても追従する。動かした後は変わらない (前と同じ)。
- 読まれない `viewportRef` を消した (要素は `viewportNode` の state で持つ)。
- 生のテキストの 2 重を消した。`GeoDocument.rawText` をやめ、`rawText` の state だけが持つ。
  - テキストの源は、読めなかったときも Raw の欄に出すために、パースの前に `rawText` へ入れる (前と同じ)。
  - Shapefile と FIT は、Raw の欄に出す要約の文字列を自分で作る。`parseShpDocument`・`parseFitDocument` は `{ document, rawText }` を返す。
  - `finalizeDocument`・`parseGpxDocument`・`parseKmlDocument` から、使わない `rawText` の引数が消えた。
- `containerSize` と `clientWidth` の 2 か所から大きさを読む所 (調査の「大きさを 2 つの所から読む」) は、方針の行に無いのでそのままにした。

## 挙動が変わった所

- 変わらない。動かした後に枠を広げても視点が動かないこと、「データに合わせる」の後は枠の変化に追従することを、前後で確かめた。

## 確かめ方

- `tsc -p tsconfig.app.json --noEmit` と、`GeoMapPreview.tsx` の eslint が通る (新しい `eslint-disable` は無い)。
- vitest `Viewers/Specialized` の 57 ファイル 694 件が通る (`geoMapFitBuffer` を含む)。
- e2e の画面の比較 (前 = 着手時の HEAD、後 = 作業ツリー): `vwc-geomap-gpx`・`vwc-geomap-geojson`・`vwc-geomap-kml-raw` が TOTAL 0。PNG は 2 枚で数百バイトの差があり、見た目は同じ (タイルの読み込み失敗の画像アイコンの描き直しの揺れ)。
- 操作の台本 (一時、コミットしない) を GPX と GeoJSON で前後の版で流し、線の点と印の位置が全部同じ: 初期表示・ズームイン・ドラッグでパン・枠を縮めても動かさない・データに合わせる・枠を広げると追従・ホイール・ダブルクリック。
