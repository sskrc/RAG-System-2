# CAE・2D CAD・DCC・埋め込みのサムネイルのプレビュー (R3 の束 Q5・Q6・Q7、2026-12-05)

plan `preview-format-candidates-r3-2026-12-05.md` の Q5・Q6・Q7。行の見立ては research `preview-format-candidates-r3-triage-2026-12-05.md`。
3 つの束を 1 回の取り込みで合わせた。

## Q5 CAE・2D CAD・EDA の図面

- 新しいビューア (`cae2d`): Jw_cad の jww・SXF の sfc/p21・ScanNCut の fcm・Specctra の dsn・IPC-2581・ODB++ の `features` を 2D で描く (レイヤの切り替え・情報・元の文)。
  ANSYS の rst・Nastran の op2・ACIS の sat/sab は描かずに一覧 (ACIS は頂点を点群でも)。
- 既存の 3D に Fluent の ASCII の cas・unv・Abaqus の inp・Nastran の bdf のメッシュ (読み手は c14b194f で先に入れた)。既存の GDS のビューアに OASIS (KLayout の参照の出力と t1.1〜t12.1 で一致)。
- 重なり: `.rst` (文書)・`.sfc` (ROM)・`.dsn` (OrCAD) は `cae2d` の sniff で、行を前に置いた。`.bdf` は EDF の行の sniff に `bdf` を足し (BioSemi/EDF の頭だけ)、3D は Nastran の文だけ、
  後の BDF フォントは `STARTFONT` だけを取るので、3 つは排他。`.bdf` の絵は今までの信号の絵のまま (3D の規則より前に置いた)。
  拡張子の無い ODB++ の `features` は、名前だけでは取らず頭が ODB++ のときだけ取る行 (`cae2d-odb`) にした。
- 行わなかった・一部: jwc (仕様も見本も無く、開くと「読めません」)・バイナリの Fluent cas・SXF の AP202 の形 (情報だけ)・sab (見本なし)・OASIS の台形の一部は近似・
  ANSYS/Nastran の結果の値 (頭と一覧だけ、先頭 16 MiB)・ODB++ の tgz/zip の丸ごと・bdf の INCLUDE。IPC-2581 の `.xml` の形は取らない (ありふれた拡張子)。

## Q6 3D・DCC

- 新しいビューア (`dcc`): 形は blend・usda・ma・bgeo・lwo、構造の木は blend・usda・abc (Ogawa)・ma・mb・hip・bgeo・lws・Live2D、ノードの図は mtlx・sbs、曲線は Live2D の motion3。
- 重なり: `.abc` は Alembic の `Ogawa` の印のときだけ (ABC 譜は今の行)。
- 行わなかった・一部: pdo (公開の見本も仕様も無い)・usdc・bgeo.sc・sbsar・moc3 そのもの。Alembic・mb・hip は形を描かない。blend は親の変換・モディファイア・材質を当てない。
  Blender 3.6 以降と zstd の blend、本物の hip は見本が無く試していない。

## Q7 埋め込みのサムネイル

- 新しいビューア (`embedded-thumb`): max・SolidWorks・Inventor・Fusion・SketchUp・Revit・dwg・mxd・Affinity・Figma・CorelDRAW・InDesign・Publisher・OmniGraffle・fla の 24 拡張子。
  「この形式の中身は描けません。ファイルに入っているプレビュー画像を出しています」と出し、中の絵と情報 (版・作者・日付) と入れ物の中の名前を出す。絵の無いファイルはそう言う。
- 重なり: `.pub` (SSH の公開鍵)・`.max`・`.mxd` は OLE の頭のときだけ、`.fig` (MATLAB・xfig) は zip か `fig-` の頭のときだけ。
- 確かめていないもの: fig・graffle・f3d・f3z・fla・afdesign・旧 RIFF の cdr は自作の見本だけ、Inventor・mxd・Revit・cmx は見本なし。

## 取り込みで直したもの

- `Cae2dPreview`: 描く前に canvas のフックが付いて、2D の図面が全部空だった。読み込みと描画を分け、別のタブの間も canvas を残す。
- `DccGraph`: 図の一覧が 1 行に切れて図を切り替えられなかった。`SelectMenu` にした。
- 見本の `t1.1.oas` は本当に空のライブラリだったので `t9.1.oas` に替えた。
- `earthSci/GridView.tsx` (c14b194f で入れた) の数を、幅の閾値の番人 (`breakpoints.test.ts`) が手書きの幅と誤って咎めたので、名前の付いた定数にした。

## 確かめたこと

- 本番ビルドで `e2e/viewer-smoke.mjs` の Q5・Q6・Q7 の行 (43 行) が全部通った。cae2d・dcc・embedded-thumb と 3D の unv・inp・bdf・cas の PNG を目で見た。
  見た目の残り: `bed.sat` は疎な点群 (そういう中身)、`garland.dsn` のパッドの文字が緑に橙で見にくい。
- tsc 0・eslint 0。共有のファイルには並走の Q15 の変更が混ざっていたので、それを除いた中身だけを取り出した木で tsc と番人を流した
  (落ちたのは既知の cssModules と、木に `setup/` などが無いことによるもの)。
