# 大きさを測る土台を 1 つにした (AR-89)

方針: [architecture-review-leftovers-2026-10-30.md](../plan/open/architecture-review-leftovers-2026-10-30.md) の AR-89。

## 変えたこと

要素の大きさを測るだけの `ResizeObserver` を、共有のフック `useElementSize` に寄せた。

- `PcapPreview.tsx`: 自前の `useElementHeight` を消し、`useElementSize(listRef).height` にした。
- `SequencePreview.tsx`: 自前の `useElementBox` を消し、`useElementSize` にした (`box.h` は `box.height`)。
- `TouchstonePreview.tsx`: 描画の枠の大きさを測る `useEffect` を消し、`useElementSize(stageRef)` の値を切り捨てて `size` にした。

## 残したもの

測るだけではないものは、そのまま残した。

- 描画し直す・視点に渡す・ピクセル比を扱うもの (threeHost・useCanvasViewport・Dicom・Nifti・Vcd・Vocaloid・AudioAnalysisPlayer)。
- `EdfPreview` は、描画の枠がタブで付いたり外れたりするので、タブに合わせて観測し直している。フックは `ref` が変わっても付け直さない。
- `GeoMapPreview` はコールバック ref と `window` の resize への退避を持つ。
- `SequencePreview` の 2 つ目 (文字幅を一緒に測る)・`VideoPlayer` (高さを丸める)。
- `ZoomablePreviewImage` と `useStagePanZoom` の 2 系統は、10-18 の決めどおり。

## 番人

`Viewers/Common/__tests__/elementSize.test.ts`: ビューアで `new ResizeObserver(` を持つファイルは、理由を添えた名簿にあるものだけ。独自の `useElement*` フックの定義も禁じる。新しい観測は、フックにするか名簿に理由を書くかの選択になる。

## 確かめ方

- tsc・eslint (触った 3 ファイルと番人): 指摘なし。
- vitest `src/components/FileExplorer/Viewers`: 114 ファイル 1113 件通過 (番人 2 件を含む)。
- 画面の比較 (e2e, 着手時の HEAD と作業ツリー、dark): vwc-sequence-gb・-gb-seq・-gb-features・-fastq・-fastq-quality・-fasta-seq、vwc-pcap・-detail・-stats、vwc-touchstone・-smith・-table の 12 場面で TOTAL 0。

## 残ったこと

AR-116 (要らない export) は最後の段として残る。
