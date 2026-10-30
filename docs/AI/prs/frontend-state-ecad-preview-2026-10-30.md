# EcadPreview の描画の荷と「いま見せているもの」の持ち主を 1 つにした (S6、2026-10-30)

方針 [frontend-state-owners-2026-10-30.md](../plan/done/frontend-state-owners-2026-10-30.md) の S6。調査は [frontend-large-files-2026-10-18.md](../research/done/frontend-large-files-2026-10-18.md) の 6 節。
対象は `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/EcadPreview.tsx` と、共有の `Common/useCanvasViewport.ts`。

## 変えたこと

- 「いま何を見せているか」を `Shown` 1 つの型にした (`pcb`・`sch`・`lib` のどれか)。`libSel` があれば `lib` が勝つ。`kind` と `pcb`・`sch`・`libSel` の組と `drawRef.t` で 3 通りに持っていたものを、`shown` (state からの派生値) 1 つから読む。
- 描画の荷 (`drawRef`) は、`shown` と設定 (`pcbOpt`・`schOpt`・`hlNet`・`sel`・`libUnit`・レイヤの版) から作る effect 1 つだけが書く。
  - 前は、読み込み 7 か所と `openSheet`・`showEagleSheet`・`showPackage`・`selectSymbol`・`showFootprint`・`showBoard` の 6 か所、合わせて 13 か所が丸ごと書き、さらに設定を写す effect 2 つがあった。
  - 各ハンドラは state (`setSch`・`setLibSel` など) を書くだけになった。
- 「収める」も、見せているものが変わったときに 1 回だけ行う (`frame` の effect 1 つ)。
  - ファイル・シート・記号・部品・ユニットの切り替えと、基板に戻るときが、それぞれ手で `fit` を呼んでいた。ユニットの effect が選び直しの後にもう一度収めていた重複もなくなった。
  - 「画面に合わせる」ボタンは、同じ `frame` を収める。
- 種にする設定を 1 通りにした。読み込みの初めに `pcbOpt`・`schOpt` を既定に戻し、描画の荷はいつも state の設定から作る。読み込みの effect が `pcbOpt` を読まなくなったので、`eslint-disable` 1 つを消した。
- EAGLE のシートの番号 (`sheetIdx`) の state を消し、今の `sch` が `eagle.sheets` の何番目かを描画で求める。
- カーソルの座標 (`status`) は、小さなストア (`createCursorStore`) と `CursorReadout` に移した。ポインタが動いても、読み出しの部品だけが描き直される (前は部品全体)。
- `useCanvasViewport` の `fit` が、箱が不正なときも含めて `touched` を false にする。呼び手が `fit` の前に `viewRef.current.touched = false` と書いていた所を全部消した (EcadPreview 14 か所・XschemPreview 2・FitsPreview 2・IcLayoutPreview 2)。VcdPreview は自前の視点で、`fitView` の中で既に持っているので、そのまま。VensimPreview に同じ書き方は無かった。
  - 使わなくなった `viewRef` の取り出しと依存も消した。

## 挙動が変わった所

- 変わらないことを前後で確かめた。EAGLE のシートで今のシートをもう一度押したときの「収め直し」は、見せているものが変わらないので `fitNow` を呼ぶことで残した。
- `fit` が箱の不正でも `touched` を false にするのは、前に呼び手が `touched = false` を先に書いていたときと同じ結果。

## 確かめ方

- `tsc -p tsconfig.app.json --noEmit` と、触ったファイルの eslint が通る (新しい `eslint-disable` は無い)。
- vitest: `Viewers/Common` の 16 ファイル 118 件 + `useCanvasViewport` に「`fit` が `touched` を戻す」を足して通る。
- e2e の画面の比較 (前 = 着手時の HEAD、後 = 作業ツリー): `vwc-kicad-pcb`・`vwc-kicad-pcb-footprint`・`vwc-kicad-sch`・`vwc-eagle-brd`・`vwc-eagle-sch`・`vwc-xschem`・`vwc-fits`・`vwc-gds` が TOTAL 0。PNG はバイト比較で 7 枚が同じ、1 枚 (`vwc-kicad-pcb-footprint`) はフィルタ後の 6 バイトだけ違い、見た目は同じ。
- 操作の台本 (一時、コミットしない) を前後の版で流し、canvas の中身の指紋が全部同じ: 基板 (カーソルの読み出しが出る・消える、部品へ寄る・基板に戻る、ズーム → 画面に合わせる、レイヤの切り替え、パッドの表示の切り替え)・回路図 (ズーム → 収める、階層シートの切り替え、表示の設定)・EAGLE の回路図 (同じシートの収め直し)・記号ライブラリ (記号の切り替え、ユニット 2)。

## 残ったこと

- 未解決の記号 (`missing`・`clipped`) を可変の文書から state に写す 2 か所、レイヤの表示の ref と版の数、`clickRef` は、方針の行に無いのでそのままにした。
