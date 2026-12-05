# 未対応形式のプレビュー: 残り (2026-12-05)

`preview-format-candidates-2026-12-05.md` (done) から分けた残り。元の一覧は `preview-format-candidates.md` (docs/ 直下)。
実現性「高」で依存の要らない 21 束は取り込み済み。ここに残すのは、コードの作業が要るものだけ
(画面と本物のファイルでの確認は user-actions の U33〜U35)。行わないと決めるのは利用者で、ここでは決めない。

## 進み具合

| # | 中身 | 状態 |
| --- | --- | --- |
| R1 | **新しい依存が要る形式**: Lottie/Rive/SVGA/Spine・Guitar Pro/Power Tab/TuxGuitar (alphaTab)・MEI/MuseScore (verovio)・DuckDB・Apache Arrow/Feather・Access・CERN ROOT (jsroot)・PMTiles/MBTiles/MVT/GeoTIFF/GeoPackage・IFC (web-ifc)・3DM (rhino3dm)・OpenSCAD・BPMN (bpmn-js)・Vega/Vega-Lite・Typst・Pikchr・SID/YM ほかのレトロ音源・CHM・旧 HWP。取りまとめ役がコンテナで 1 つずつ入れ、`pnpm audit` を通す。WASM は `public/libs/` | 未 |
| R2 | **サーバーが要る形式**: zst/xz/lz4/lzma の圧縮・jar/war/whl/nupkg/gem/crate/vsix ほかのパッケージ (アーカイブの一覧に足す)・CBT/CBA (漫画)・Anki (apkg)・Zarr (フォルダ) | 未 |
| R3 | **一覧の中・低・極低の行** (147 行) | 未 |
| R4 | **既存の G-code ビューアが切削の G-code を描かない**: 押し出し (E) の無い移動を「移動」として隠すので、`nc`・`ngc` の切削のファイルが空に見える (P9a で見つけた。`.cnc`・`.tap` は回路のビューアへ回した) | 未 |
| R5 | **束の中で省いた変種** (各束の「状態」の欄、done の文書): WFDB の形式 8/310/311・Q0/Q4・ORC・DLIS・miniSEED 3・旧 EVT・gcda・tfplan・HUS/VIP の刺繍・CTB v4 以降の層・.clr・.pwmo・.goo・バイナリの DirectX・md5anim・NRRD の bzip2・.logicdata・Vegas・HCA の復号・Wwise の Vorbis・.gig の再生・BMS の #RANDOM・WaveDrom の reg・BSD mdoc の man・XPS のフォント・C3D のアナログ・ksplat の圧縮・.scn・PICO-8 の pxa・PKCS#12 の旧 PBE ほか | 未 |
| R6 | **衛星軌道を SGP4 にする** (いまは二体 + J2 の近似で、画面に近似と出している) | 未 |
