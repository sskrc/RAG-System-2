# ビューアの負荷の上限を 6 か所で直した (47f)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 47f。
調査: [security-leftovers-remaining-2026-10-31.md](../research/done/security-leftovers-remaining-2026-10-31.md) の 47。
元の記録は [security-review-fixes-2026-10-12.md](security-review-fixes-2026-10-12.md) の段 12。

ビューアはファイルをブラウザの主スレッドで読む。ファイルが言う数が、そのまま仕事の量になる形を 6 か所で直した。
どれもサーバーは変えていない。

## 欠陥と直し方

- **EAGLE の回路図 (`ic/eagleXml.ts`)**:
  記号の予算 (`MAX_SCH_SYMBOL_POINTS`) はファイル全体で 1 つで、シート 1 で尽きると、欠けていない後のシートにも「一部のみ描画」の印が付いた。
  予算に断られた記号を variant ごとに覚え (`refusedVariants`)、シートの部品がそれに当たったときだけそのシートに印を付ける。
  予算そのものはファイルに 1 つのままにした。記号はシートをまたいで 1 回だけ作って使い回すので、シートごとに別の予算を持たせても作る量は減らず、上限が枚数倍になるだけだからである。
- **KiCad PCB (`ic/kicadPcb.ts`)**:
  `gr_poly`・`fp_poly`・塗りの `gr_rect` (パッドの primitives も同じ経路) の点は、予算の外にあった。
  `*.Cu` の図形は銅層の数 (最大 64) だけ描かれるので、点の数に層の数が掛かる。
  点 x 層を `MAX_PCB_POLY_POINTS` (400,000。EAGLE の `MAX_PACKAGE_SHAPES` と同じ) まで数え、超えた polygon は入れずに基板を clipped にする。
- **VOX (`voxParser.ts`)**:
  XYZI のチャンクは 1 つが 1 モデルで、ボクセルが 0 個でも作られ、数に上限が無かった。
  並びは X 方向に延びるので、遠いモデルでは three の `Box3` とカメラ中心の精度が荒れた。
  `MAX_VOX_MODELS` (256) で切って truncated にする。`voxPlacements` は並びの中央を原点に置く (モデル 1 つのときは従来のまま)。
- **GenBank (`sequence/location.ts`・`sequence/parse.ts`)**:
  `readExpr` は演算子ごとに残りの文字列を `slice` していた。sticky な正規表現 (`WORD`) で、カーソルの位置から読む形にした。
  location の継続行には終わりが無く、本文と spans がファイルの大きさに従っていた。`MAX_LOCATION_CHARS` (8,000,000。SD-86 の 30 万片の join は通る) を超える location は読まず、error を付ける。継続行の連結もそこで止める。
  feature は 1 レコードに `MAX_FEATURES_PER_RECORD` (100,000) までにし、超えたら警告 `featuresCut` を出す (画面の文言は en・ja に足した)。
- **VCD (`VcdPreview.tsx`・`vcd/vcdFormat.ts`)**:
  値の列は、見える信号の数 (最大 1000) の全行を、カーソルや基数を変えるたびに書式化していた。
  `rowWindow` が信号名の列の見えている範囲 (上下 16 行ずつ余分に) を求め、`rowValues` がその行だけ書式化して残りを空にする。
  スクロールは 8 行刻みで状態に入れる。初期の高さは窓の高さ (`window.innerHeight`) にしてあり、スクロールが起きる前も見える行が空にならない。

## 確かめたこと

- `eagleSchematicResolver.test.ts` (シート 1 が予算を使い切り、シート 2 の記号は作成済み・シート 3 は空: 印は `[true, false, false]`)、`kicadPcbLayers.test.ts` (200 個 x 2,000 点 x 33 層の polygon で、描く点が上限以下・clipped。普通の基板は clipped でない)、
  `voxParser.test.ts` (4 件: モデル数の上限・上限ちょうどは truncated でない・並びが原点の両側に広がる・1 モデルは動かない)、
  `sequence/__tests__/limits.test.ts` (6 件)、`vcd.test.ts` (3 件)。
  `ic` 配下 179 件、`sequence` 61 件、`vcd` 39 件、`voxParser` 15 件が通る。`tsc` と `eslint` は 0 件。
- GenBank の切り出しの試験は、旧 `readExpr` に戻すと落ちる。
- 既存の試験のうち、VOX の「3000 チャンク」と「20,000 モデル」は、モデルの上限に合わせて数を直した。守っているのは同じ性質 (チャンクごとの二乗の読みが無い・格子の分割が上限に止まる)。
- 普通のサンプルの画面 (`vwc-vcd`・`vwc-vox`・`vwc-sequence-gb`・`vwc-kicad-pcb`・`vwc-eagle-brd`・`vwc-eagle-sch`) を、前後の版で撮って比べた。7 画面 (dark) の計算されたスタイルの差は 0 (`compare.mjs` が TOTAL 0)。着手前の HEAD と直した HEAD を、別のポートで配って撮った。

## 残ったこと

- ブラウザの主スレッドでの実測は、これまでと同じく vitest (node) だけで、実機では未実施。
- KiCad PCB のゾーンの塗り (`filled_polygon`) の点は、層ごとに別の図形として数える形でなく、この予算には入れていない。点の数はファイルの大きさに従う (層の数は掛からない)。
