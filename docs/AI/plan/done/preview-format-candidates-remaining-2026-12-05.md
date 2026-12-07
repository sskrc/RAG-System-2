# 未対応形式のプレビュー: 残り (2026-12-05)

`preview-format-candidates-2026-12-05.md` (done) から分けた残り。元の一覧は `preview-format-candidates.md` (docs/ 直下)。

12-07: 全部の行が済むか利用者の操作へ移った。残りのコードの作業は `preview-format-candidates-remaining-2026-12-07.md` に分けた。

実現性「高」で依存の要らない 21 束は取り込み済み。ここに残すのは、コードの作業が要るものだけ
(画面と本物のファイルでの確認は user-actions の U33〜U35)。R1・R3・R5 の束は plan の `preview-format-candidates-r3-2026-12-05.md`。行わないと決めるのは利用者で、ここでは決めない。

## 進み具合

| # | 中身 | 状態 |
| --- | --- | --- |
| R1 | **新しい依存が要る形式**: Lottie/Rive/SVGA/Spine・Guitar Pro/Power Tab/TuxGuitar (alphaTab)・MEI/MuseScore (verovio)・DuckDB・Apache Arrow/Feather・Access・CERN ROOT (jsroot)・PMTiles/MBTiles/MVT/GeoTIFF/GeoPackage・IFC (web-ifc)・3DM (rhino3dm)・OpenSCAD・BPMN (bpmn-js)・Vega/Vega-Lite・Typst・Pikchr・SID/YM ほかのレトロ音源・CHM・旧 HWP。取りまとめ役がコンテナで 1 つずつ入れ、`pnpm audit` を通す。WASM は `public/libs/` | D1・D2 で入れた (prs `preview-format-candidates-d1-2026-12-05.md`・`preview-format-candidates-d2-2026-12-07.md`)。条件の付くライセンスの依存 (verovio・openscad-wasm・webmscore・Spine・bpmn-js・pikchr・SID/YM) は user-actions の U40 へ移した |
| R2 | **サーバーが要る形式**: zst/xz/lz4/lzma の圧縮・jar/war/whl/nupkg/gem/crate/vsix ほかのパッケージ (アーカイブの一覧に足す)・CBT/CBA (漫画)・Anki (apkg)・Zarr (フォルダ) | ✅ 12-05 (prs `preview-format-candidates-r2-2026-12-05.md`)。`.cba`・Zarr ほかは R10 へ |
| R3 | **一覧の中・低・極低の行** (147 行) | ✅ 12-07 (plan `preview-format-candidates-r3-2026-12-05.md`)。X の行は user-actions の U40 へ移した |
| R4 | **既存の G-code ビューアが切削の G-code を描かない**: 押し出し (E) の無い移動を「移動」として隠すので、`nc`・`ngc` の切削のファイルが空に見える (P9a で見つけた。`.cnc`・`.tap` は回路のビューアへ回した) | ✅ 12-05: 押し出しが一度も無いファイルは切削として G1/G2/G3 (I/J/K・R・G17〜19・G90.1) を描き、G0 は別の色。手作りの見本でパーサを流して確かめた |
| R5 | **束の中で省いた変種** (各束の「状態」の欄、done の文書): WFDB の形式 8/310/311・Q0/Q4・ORC・DLIS・miniSEED 3・旧 EVT・gcda・tfplan・HUS/VIP の刺繍・CTB v4 以降の層・.clr・.pwmo・.goo・バイナリの DirectX・md5anim・NRRD の bzip2・.logicdata・Vegas・HCA の復号・Wwise の Vorbis・.gig の再生・BMS の #RANDOM・WaveDrom の reg・BSD mdoc の man・XPS のフォント・C3D のアナログ・ksplat の圧縮・.scn・PICO-8 の pxa・PKCS#12 の旧 PBE ほか | ✅ 12-07 (plan `preview-format-candidates-r3-2026-12-05.md` の V1) |
| R6 | **衛星軌道を SGP4 にする** (いまは二体 + J2 の近似で、画面に近似と出している) | ✅ 12-07: satellite.js の SGP4 にして近似の断り書きを消した (prs `preview-format-candidates-d2-2026-12-07.md`) |
| R7 | **各ビューアを一度描く** (Claude ができる確かめ): 約 70 のビューアは一度もマウントしていない (TTML・FCStd の木・Splat のシェーダはパーサも node で流せていない)。e2e の台本 (`apps/frontend-web/e2e/`) か CDP の模擬で、ビューア 1 つに見本 1 つ (`~/preview-samples-2026-12-05/`) を開いて、エラーにならず何かが描かれるかを撮る。本番の vite build も一度通す | ✅ 12-05 (prs `preview-format-candidates-r7-2026-12-05.md`): `e2e/viewer-smoke.mjs` で 101 行が全部通った。系統樹・Live Photo・IGES の 3 つの不具合を直した |
| R8 | **テキスト形式がエディタで直せなくなった**: Registry の行が取ったテキスト形式 (`.tsv` `.psv` `.rst` `.org` `.bib` `.graphql` `.gql` `.tscn` `.tres` `.ged` `.pgn` `.wkt` `.dtsi` `.cook` `.chordpro` `.mml` など) は、前はエディタで開いて保存できた。オーバーレイに「テキストで開く」の汎用の道が無い。直し方は利用者の判断待ち (汎用の切り替えを足す・テキスト形式は行から外す・今のまま) | 12-05 実装: 専用のビューアが開いたファイルが、ビューアが無ければエディタで開いていたもの (`planPreviewBody` が `text`) のとき、ヘッダに「テキストで開く」を出す。覚えない。画面での確かめは R7 の台本で。人の目での確かめは user-actions の U33 |
| R9 | **中身で分けきれていない拡張子**: `.key` は Keynote (zip) と PEM の秘密鍵が重なる (`archiveRoute.test` が先頭を読まずに Keynote と決める前提なので、sniff を足すと試験の前提が変わる)。FPGA のビットストリーム・刺繍の `.dst`・DAW のプロジェクトは署名が弱く、sniff を書いていない | ✅ 12-05: `.key` は zip なら Keynote、PEM なら証明書のビューア (中身は出さない)。FPGA・`.dst`・DAW の拡張子は他の kind と重ならない (候補が 1 つ) ので sniff は足さない |
| R10 | **R2 の残り**: `.cba` (ACE の復号がサーバーに無い。今の `ace` も「未対応」になる)・`.br` (brotli のクレートが無い)・`.z` (LZW)・**アーカイブの中のファイルのプレビュー** (一覧の行を押しても何も起きない。取り出しの経路はある)・**Zarr** (フォルダをプレビューで開く道が無い。`openFile` で `.zarr` のフォルダを開く形にし、子の一覧と `.zarray`/`zarr.json` を読む) | 12-05 (prs `preview-format-candidates-r10-2026-12-05.md`): アーカイブの中のファイルのプレビュー・Zarr・`.br`・`.z`・`tar.br`・`tar.z`・`taz` は済み。**ACE (`.ace` `.cba`) は行っていない**: 純 Rust のクレート `unarc-rs` は 30 形式を束ねた重い依存で、自前だと ~1700 行。入れる・写す・行わないは利用者の判断で、user-actions の U36 へ移した |
