# ガーバービュワー: 外形の断片をつないで切り抜く (2026-11-25)

調査は [gerber-piano-board-cutouts-2026-11-25.md](gerber-piano-board-cutouts-2026-11-25.md)。
Piano.zip (EasyEDA Pro) の基板モードで、基板の大部分が消え、切り欠き (スピーカーの穴) が塗られていたのを直した。

## 変えたこと

### 外形の輪を閉じる (`gerber/gerberStack.ts`)

- `parseOutlinePath`: gerber-to-svg の書く `d` (絶対の `M`・`L`・`A`・`Z`、数の続きは同じ命令の繰り返し) を部分パスに分ける。それ以外の命令があれば null を返し、何もしない。
- `closeOutlineLoops`: 部分パスの**端だけ**を、外形全体で近い順に 1 回ずつ組にし、始点に戻ってきた鎖を閉じた輪 (`Z`) にする。
  - 逆向きにたどる断片は反転する。円弧は `sweep` を反転する。
  - 隙間は直線で橋渡しする。描かれた点は動かさない。
  - 角を寄せないので、行き過ぎ (0.178 mm) より短い本物の辺 (面取り 0.151 mm) は残る。
  - 閉じない鎖 (寸法線など) は切り抜きから外す。残すと SVG が勝手に閉じて、基板でない形になる。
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

- `gerberStack.test.ts` に 10 件足した。Piano の外形の `d` そのもので、外周 1 本と切り欠き 2 つの 3 つの輪になり、面取りが残ること。
  あわせて、閉じた外形は null、反転した円弧の `sweep`、閉じない断片を外すこと、in と mm のしきい値。gerber の試験 45 件が通る。
- Piano.zip の実ファイルを、ビュワーと同じ手順 (stackup → 外形を閉じる → 再 stackup → 根を外して属性付きの `<svg>` に入れる) で headless Chrome に描いた。
  表裏とも外周がそろい、切り欠き 2 つとドリル穴が抜けた。
- 手元の他の 4 枚 (KiCad 3・EasyEDA Pro 1) は `closeOutlineLayer` が null を返し、基板の絵は変わらない。
- `tsc -p tsconfig.app.json`・eslint (変えたファイル)・`src/__tests__/style` は通る。
