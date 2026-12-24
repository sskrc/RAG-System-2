# ガーバービュワー: 外形の断片をつないで切り抜く (2026-11-25)

調査は [gerber-piano-board-cutouts-2026-11-25.md](../research/done/gerber-piano-board-cutouts-2026-11-25.md)。
Piano.zip (EasyEDA Pro) の基板モードで、基板の大部分が消え、切り欠き (スピーカーの穴) が塗られていたのを直した。

## 変えたこと

### 外形の輪を閉じる (`gerber/gerberStack.ts`)

- `parseOutlinePath`: gerber-to-svg の書く `d` (絶対の `M`・`L`・`A`・`Z`、数の続きは同じ命令の繰り返し) を部分パスに分ける。それ以外の命令があれば null を返し、何もしない。
- `closeOutlineLoops`: 部分パスの**端だけ**を、外形全体で近い順に 1 回ずつ組にし、始点に戻ってきた鎖を閉じた輪 (`Z`) にする。
  - 逆向きにたどる断片は反転する。円弧は `sweep` を反転する。
  - 隙間は直線で橋渡しする。描かれた点は動かさない。
  - 角を寄せないので、行き過ぎ (0.178 mm) より短い本物の辺 (面取り 0.151 mm) は残る。
  - 閉じない鎖 (寸法線など) は切り抜きから外す。残すと SVG が勝手に閉じて、基板でない形になる。
    ただし外した鎖が輪の外接矩形の外へ出ていれば、つながらなかったのは外周そのものなので null を返す (輪だけで切ると、切り欠きだけが残って基板が消える)。
  - 部分パスがどれも自分で閉じていれば null を返す。正しい基板は今までと同じ絵のまま。輪が 1 つもできないときも null。
- `closeOutlineLayer`: 外形の converter の `<path>` を集めて上に通し、閉じた `d` 1 本に置き換えた `layer` を返す。
  距離のしきい値 `OUTLINE_GAP_MM` (0.3 mm) は、層の単位 (1000 倍の mm か in) に直して使う。

gerber-plotter の `outlineGapFill` は使わなかった。mm のファイルでしきい値が 1/25.4 になり、角まで寄せるため。

### ビュワー (`GerberViewer.tsx`)

- `pcbStackup` のあと、外形が `closeOutlineLayer` で直るときだけ、外形の converter を直した写しに替えて `pcbStackup` をもう 1 回呼ぶ。
  converter を渡すので再パースは無い。基板モード (`top`/`bottom`) はこの結果を使う。
  レイヤーモードは元の converter のまま (ファイルに描かれたとおりの外形の線)。
- 基板モードとレイヤーモードの `<svg>` に、ライブラリが根に書く `fill-rule`・`clip-rule` (evenodd)・`stroke-linecap`・`stroke-linejoin` (round)・`stroke-width` (0) を付けた (`GERBER_ROOT_ATTRS`)。
  根を外して入れ直すときに落ちていた。切り欠きが抜けるかどうかが外周との回る向きに左右されなくなる。

## 確かめ方

- `gerberStack.test.ts` に 11 件足した。Piano の外形の `d` そのもので、外周 1 本と切り欠き 2 つの 3 つの輪になり、面取りが残ること。
  あわせて、閉じた外形は null、反転した円弧の `sweep`、内側の閉じない断片を外すこと、外周が閉じないときは null、in と mm のしきい値。gerber の試験 46 件が通る。
- 画面と同じ載せ方で描いた: node で `pcbStackup` → 外形を閉じる → 再 stackup、の SVG を、Chrome で本物の `sanitizeSvgMarkup` と `replaceWithSvgMarkup` (esbuild で束ねた `svgSanitize.ts`) で `<svg>` に入れ、
  `GERBER_ROOT_ATTRS` を React と同じ属性名で付けた。id が固定なので 1 ページに 1 枚ずつ。React の部品そのものと app の CSS は通していない (色は同じ値を手で書いた)。dev と demo にはまだ入れていない。
  - Piano: 直す前は利用者の見た崩れがそのまま出る。直した後は表裏とも外周がそろい、切り欠き 2 つとドリル穴が抜ける。
  - 外形を閉じても `clip-rule` が無いと、基板の形は戻るが切り欠きは塗られたまま (外周と切り欠きが同じ向きに回る)。2 つの修正は両方要る。
- 他の 3 枚 (KiCad の `gerber.zip`・`e2e/samples/vwc/board-gerbers.zip`、EasyEDA Pro の `Gerber_PCB1_2026-10-06.zip`) は `closeOutlineLayer` が null で、切り抜きは前と同じ。
  根の属性で、基板モードもレイヤーモードも線の端と角が丸くなった (PCB1 の 7 セグのシルク、配線の端、文字)。円形のアパーチャの線は端が丸いので、こちらがガーバーどおり。
- `tsc -p tsconfig.app.json`・eslint (変えたファイル)・`src/__tests__/style` は通る。
