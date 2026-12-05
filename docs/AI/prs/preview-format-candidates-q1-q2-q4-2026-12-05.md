# 生体信号・顕微鏡と体積・地球科学の形式のプレビュー (R3 の束 Q1・Q2・Q4、2026-12-05)

plan `preview-format-candidates-r3-2026-12-05.md` の Q1・Q2・Q4。行の見立ては research `preview-format-candidates-r3-triage-2026-12-05.md`。
3 つの束を 1 回の取り込みで合わせ、本番ビルドを 1 回作って確かめた。

## Q1 生体信号

- 既存の EDF のビューアに読み手 13: fif・cnt (Neuroscan/ANT)・abf (ABF1/2)・smr (32 ビット)・acq・plx・nex/nex5・scp・mfer/mwf・nirs・set/fdt (EEGLAB の MAT v5)・win/win32。
- MAT v5 の読み手は共通 (`matFile/matV5.ts`)。Q12 の `.mat` も使う。
- 既存のモーションキャプチャのビューアに OpenSim: `.trc` はマーカーの点、`.mot`/`.sto` は曲線、`.osim` は体と関節の木。
- 重なり: `.nex` (系統樹)・`.win`・`.trc` (車載)・`.sto` (Stockholm) は sniff。`edf` と `motionCapture` の行を `phylogeny` の前へ動かした。
- 行わなかった: `.smrx` (Spike2 の 64 ビットは別の形式)・MAT v7.3 (HDF5) の `.set` (D2d へ)。mfer と win は仕様から作った見本だけ、nex5 は見本なし。

## Q2 体積・面・顕微鏡

- 既存の NIfTI のビューアに mgh/mgz (gzip はヘッダが言う所まで展開)。既存の 3D に FreeSurfer の面 (pial・inflated・smoothwm・sphere)。
  隣の curv・thickness・sulc・`../label/*.annot` を色の選択に出す。`curv`/`annot` だけを開いたら隣の面に塗る。
- 新しい顕微鏡のビューア (`microscopy`): czi・lif・nd2・oib・眼科 OCT (e2e・fda・fds)・xisf。範囲を読むので大きなファイルを丸ごと持たない (oib を除く)。
  チャンネルごとの色と表示の範囲・Z/B スキャンと時間のスライダー・シリーズの一覧・情報。
- OLE (CFB) の読み手を共通にした (`cfb/cfbReader.ts`)。Q7・Q10・Q11 も使う。
- 読めないと出すもの: CZI の LZW・JPEG XR・Zstd、ND2 の v1/v2 と非可逆の JPEG 2000、XISF の lz4・zstd、FreeSurfer の四角形の面。OCT の患者名と生年月日は出さない。
- 確かめていないもの: pial/curv と OCT は自作の見本だけ。ND2 の Z と時間の振り分けは実ファイルで合うか分からない。行わなかった: oif・lsm (D2c)・ims (D2d)・OCT の `.img`。

## Q4 地球科学・GIS

- 新しいビューア (`earthSci`): NetCDF-3 と GRIB1/2 は場の図とスライダー、BUFR は節と記述子、点群 (las・e57・pts・ptx) は three.js で高さ・色・強度・分類で塗る、
  MapInfo の tab/mid・ArcGIS の lyrx/aprx・QGIS (qgz・qgs・qlr・qml) はレイヤの木、BSB/KAP は絵に復号。
- 既存の地図のビューアに osm・osm.pbf・o5m・mif・S-57 (`.000`)・LandXML。緯度経度の無い LandXML と MIF は平面図。
- 重なり: `.nc` (CDF の印。Amber は Q3 の `molecule-sim` が先)・`.las` (検層のテキストは今の行)・`.mid` (MIDI の `MThd` 以外)・`.qml` (Qt)・`.xml` (LandXML の根だけ。ほかの XML は今の道)。
- 行わなかった・一部: NetCDF-4/5 (D2d)・LAZ (D2c)・GRIB の CCSDS と球面調和と縮約ガウス格子・BUFR の値・S-101 は件数だけ・地図の形式は先頭 5000 の地物まで。
  o5m・lyrx・aprx・LandXML・pts・ptx・qgz は自作の見本だけ。

## 一緒に入ったもの

Q5 (CAE) の 3D のメッシュの読み手 (`model3d/caeMesh.ts`・`caeSniff.ts`・`caePalette.ts`) は、Q2 と同じ `model3d/index.ts`・`sniff.ts` に分岐があるので先に入れた。
Q5 の行 (kind) はまだ無く、`.cas` などはまだこの道に来ない。

## 確かめたこと

- 本番ビルドで `e2e/viewer-smoke.mjs` の 80 行 (edf・motionCapture・nifti・3d・microscopy・earthSci・geomap)。初回は 3 行に問題: EEGLAB の `.set` に兄弟の `.fdt` を
  `with` で足し、小さな格子 (8×6) が点にしか見えないのを画素の拡大で直し、QML の木を 3 段まで開いた。直したあと全部通った。CZI・KAP・OSM・NetCDF・QML の PNG を目で見た。
- tsc・eslint・番人 (`registry.test.ts` の重なりの表を手で直した)。`src` の vitest の落ちは、まだ取り込んでいない束のファイルと既知の cssModules だけ。
