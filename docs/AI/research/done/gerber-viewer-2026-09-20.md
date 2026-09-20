# ガーバービュワーが基板を描けていない (2026-09-20)

調査だけ。直し方は `docs/AI/plan/done/gerber-viewer-2026-09-20.md`、入った修正は `docs/AI/prs/gerber-viewer-2026-09-20.md`。

対象は `apps/frontend-web/src/components/FileExplorer/Viewers/Specialized/GerberViewer.tsx` と
`apps/frontend-web/src/utils/svgSanitize.ts`、`apps/backend-rs/src/common/metadata_extractor.rs` の
`scan_zip_for_gerber`。

## 要点

**銅箔・パッド・ドリルが 1 つも表示されていない。** シルクと外形だけが描かれ、それを基板として見せている。
「少しおかしい」ではなく、基板の主要部が丸ごと欠けている。原因はガーバー側ではなく
`sanitizeSvgMarkup` の名前空間宣言漏れで、パッドを持つレイヤーが**全部空文字に潰されている**。

## 1. サニタイザが `xlink:href` を持つレイヤーを全消しする (主因)

`gerber-to-svg` はパッドの実体を `<defs>` に置き、配置を `<use xlink:href="#...">` で参照する
(`node_modules/gerber-to-svg/lib/_flash-pad.js:10`)。`xlink` 接頭辞は出力のルート `<svg>` が
`xmlns:xlink` で宣言している。

ところが GerberViewer はサニタイズ前にそのルート `<svg>` を捨てている:

```js
.replace(/<svg\b[^>]*>/i, '')   // ← xmlns:xlink の宣言もここで消える
```

`sanitizeSvgMarkup` は受け取った断片を `<svg xmlns="...">` **だけ**で包み直し `image/svg+xml` で
`DOMParser` にかける。接頭辞 `xlink` が未宣言なので XML としては構文エラーになり、
`parsererror` 判定に引っかかって `''` が返る。

Chrome 実測 (headless、`DOMParser` 直叩き):

```
Namespace prefix xlink for href on use is not defined
```

包む側に `xmlns:xlink="http://www.w3.org/1999/xlink"` を足すとエラーは消え、`use` はそのまま残る。

合成した 2 層基板 (40 x 25 mm、パッド 16・トレース 3 本・両面シルク・外形・インチのドリル) で
現行コードをそのまま流した結果:

| ファイル | units | `<use>` の有無 | サニタイズ前 | 後 |
| --- | --- | --- | --- | --- |
| F_Cu.gtl | mm | あり | 1378 | **0** |
| B_Cu.gbl | mm | あり | 1176 | **0** |
| F_Mask.gts | mm | あり | 1109 | **0** |
| B_Mask.gbs | mm | あり | 1109 | **0** |
| F_Paste.gtp | mm | あり | 1109 | **0** |
| testboard.drl | in | あり | 1105 | **0** |
| F_Silkscreen.gto | mm | なし | 318 | 353 |
| B_Silkscreen.gbo | mm | なし | 159 | 194 |
| Edge_Cuts.gm1 | mm | なし | 172 | 207 |

フラッシュ (パッド) を 1 つも持たないレイヤーだけが生き残る。銅箔レイヤーは必ずパッドを持つので、
**実在する基板ではまず全滅する**。レイヤー一覧には行が出るので、消えていることに気付きにくい。

サニタイザは他からも使われているため、直す場所は GerberViewer ではなく `svgSanitize.ts` 側。

## 2. レイヤーごとの単位 (inch / mm) を無視している

`gerber-to-svg` の viewBox は**そのファイル自身の単位の 1000 倍**で、単位はファイルごとに違う
(`converter.units` が `'in'` か `'mm'`)。GerberViewer は `viewBox` の数値だけを読んで全レイヤーの
外接矩形を取り、単位を見ていない。

上の基板 (ガーバーは mm、ドリルはインチ — Altium / Eagle でごく普通の組み合わせ) での実測:

```
mm のレイヤー   viewBox [-50, -50, 40100, 25100]
ドリル (inch)   viewBox [177.2, 255.9, 1003.9, 472.5]
```

25.4 倍ずれる。ドリル穴は基板の左下隅に 1/25.4 のサイズで固まり、しかも外接矩形を広げないので
気付きにくい。逆に**ガーバーがインチでドリルが mm** の場合は外接矩形が 25.4 倍に膨らみ、
基板が隅の点になる。

`pcb-stackup-core` は多数決で基準単位を決めて `scale()` でそろえている
(`lib/_gather-layers.js:118` の `getScale`)。同じ処理が GerberViewer には無い。

## 3. 画像を持たないファイルが外接矩形を壊す

バックエンドは `.txt` をガーバー拡張子に入れている (Altium の Excellon が `.TXT` のため)。
GerberViewer も `.txt` を無条件に `filetype: 'drill'` で流す。README.txt を食わせると:

```
units = ''   viewBox = [0, 0, 0, 0]   layer.length = 0
```

これが外接矩形の計算にそのまま混ざる。**原点を含まない座標系の基板** (Altium で X=100mm 付近に
置いた版など、実務では多い) では外接矩形が原点まで引き伸ばされ、基板が隅に小さく出る。
さらに中身が空のレイヤー行がサイドバーに 1 行増える。

## 4. レイヤーの種類を見ていない

色は `LAYER_COLORS[loadedLayers.length % 8]` — **zip 内の並び順**で虹色に割り当てている。
重ね順も同じ。銅・レジスト・シルク・外形・ドリルの区別が無いので、

- 同じ基板でも zip の並びが変われば色が変わる
- 表裏が同じ色になりうる
- 外形が銅の下に隠れる

`whats-that-gerber` (`gerber-to-svg` と同じ tracespace 系) に名前を渡すと種類と面が取れる。
KiCad 5/6/7/8、Altium/JLCPCB、Eagle の命名をひと通り実測した結果:

```
copper      top     board-F_Cu.gbr / board-F.Cu.gtl / Gerber_TopLayer.GTL / board.cmp
copper      inner   board-In1_Cu.gbr / Gerber_Inner1.G1
soldermask  top     board-F_Mask.gbr / Gerber_TopSolderMaskLayer.GTS / board.stc
silkscreen  bottom  board-B_Silkscreen.gbr / Gerber_BottomSilkscreenLayer.GBO
solderpaste top     board-F_Paste.gbr / Gerber_TopPasteMaskLayer.GTP
outline     all     board-Edge_Cuts.gbr / Gerber_BoardOutlineLayer.GKO
drill       all     board-PTH.drl / Drill_NPTH_Through.DRL / Gerber_Drill.TXT
```

**取りこぼし 2 件**:

- `README.txt` → `drill` と判定される。`.txt` は中身を見ないと Excellon と区別できない
  (Excellon は `M48` ヘッダか `T01` などのツール指定で始まる)。
- `__MACOSX/._Gerber_TopLayer.GTL` → `copper top` と判定される。macOS が zip に入れる
  AppleDouble のリソースフォークで、中身はバイナリ。除外していない。

`board.dri` (Eagle のドリル統計) は `null`、`board.drd` (Eagle のドリル本体) は `outline` と
誤判定される。調査時点ではバックエンドが両方とも拾っていなかったので無害だったが、
2026-09-20 の修正で `.drd` を拾うようになったため**残課題に変わった**
(`docs/AI/prs/gerber-viewer-2026-09-20.md` の「残っていること」)。手元に Eagle の実ファイルが無く未確認。

## 5. 合成 SVG に寸法が無く、はみ出す

`<svg viewBox=...>` に `width` / `height` / `preserveAspectRatio` が無い。SVG の既定は
`width: 100%; height: 100%` なので、flex の中では親いっぱいに伸びる。`maxWidth/maxHeight: 100%`
では抑えきれず、縦長の基板はステージからはみ出す (ヘッドレスのスクリーンショットで確認)。
`pcb-stackup` の出力は実寸の `width` / `height` を持つので、同じステージで正しくレターボックスされる。

## 6. その他

- **直列ロード**: `for` の中で 1 枚ずつ `await`。10 レイヤーなら 10 往復を順番に待つ。
- **拡大できない**: パン・ズームが無く、シルクの文字を読めない。
- **バックエンドの拡張子表が薄い**: `scan_zip_for_gerber` の `gerber_exts` に**内層** (`.g1`〜`.g16`)、
  ペースト (`.gtp` / `.gbp`)、外形の別名 (`.gko`)、Eagle (`.cmp` / `.sol` / `.stc` / `.plc`)、
  `.gbrjob`、`.ger`、`.pho` が無い。内層のある 4 層基板は内層が落ちる。
  また `has_gbr` は `.txt` と `.pcbdoc` 以外が 1 つでもあれば立つので、`.drl` だけの zip も
  ガーバー扱いになる。

## 7. JLCPCB のマルチカラーについて

現状の viewer には実基板の見た目 (レジスト色) という概念が無い。レイヤーを虹色で重ねるモードだけ。

`pcb-stackup` (tracespace、`gerber-to-svg` と同じ 4.2.x 系) が銅・レジスト・シルク・ペースト・
外形・ドリルを実基板の重ね順で合成し、表裏 2 枚の SVG を返す。色は 7 つの口
(`fr4` / `cu` / `cf` / `sm` / `ss` / `sp` / `out`) で差し替えられる
(`pcb-stackup-core/lib/board-color.js`)。`cf` は「レジスト開口部の銅」= 表面処理の色なので、
HASL (銀) と ENIG (金) の切り替えもここで効く。

**注意点**: `pcb-stackup` は色を `<defs>` の中の `<style>` 要素に
`.<id>_fr4 { color: ... }` という形で書く。`sanitizeSvgMarkup` は `<style>` を禁止要素として
落とすので (グローバル CSS になるため、落とすのが正しい)、**そのまま通すと色が全部消える**。

合成基板で実測したところ、`id` を固定すればクラス名 (`pcbv_fr4` など) が決まるので、
アプリ側の CSS で custom property から色を与えれば `<style>` 無しで成立する。サニタイザを
通しても `<use>` 71 個・`<mask>` 3 個はそのまま残り、`<style>` だけが落ちることを確認した。

## 検証に使ったもの

実ファイルが手元に無いため合成基板を作った (2 層 40 x 25 mm、`%FSLAX46Y46*%` / `%MOMM*%`、
パッド 16・トレース 3 本・裏面ベタ・両面シルク・ペースト・外形、**ドリルだけインチ**、
それに README.txt)。生成スクリプトと headless Chrome のハーネスは scratchpad のみで、
リポジトリには置いていない。再現手順は plan 側に書いた。
