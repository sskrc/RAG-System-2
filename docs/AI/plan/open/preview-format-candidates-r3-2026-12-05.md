# 未対応形式の中・低・極低の行と、依存の要る形式を実装する (2026-12-05)

調べは research の `preview-format-candidates-r3-triage-2026-12-05.md` (行ごとの記号 A/B/C/S/X と、拡張子の重なり)。
親の残りの表は `preview-format-candidates-remaining-2026-12-05.md` (R1〜R9)。ここはそのうち R1・R3・R5 の段を束に分けたもの。

## 進め方 (第 1 段と同じ。違いだけ)

- 1 束を Sonnet のサブエージェント 1 体が実装し、共有のファイルへの変更は manifest に書く。取り込みは Sonnet の取り込み役が
  1 束ずつ合わせ、`src` 全体の vitest を流す。取りまとめ役が差分を見てコミットする。試験のファイルは書かない (利用者の指示)。
- **✅ の条件**: 型・lint・番人に加えて、`e2e/viewer-smoke.mjs` (R7 で作った) で、その束のビューアを本番ビルドで見本 1 つずつ開いて、
  エラーなく描けたこと。
- 拡張子の重なり (research の表) は、束の指示に sniff を必須として書く。
- 記号 X の行は作らない。理由を research に書いたまま、利用者に渡す (行わないと決めるのは利用者)。
- C の行は「中の絵 + 情報」を正直に出す。描けないものを描けたように見せない。

## 束

| 束 | 中身 (記号 A/C の行) | 状態 |
| --- | --- | --- |
| Q1 | 生体信号: fif・cnt・abf・smr/smrx・acq・plx/nex/nex5・scp・mfer・nirs・set/fdt (MAT v5)・WIN/WIN32・OpenSim (trc/mot/sto/osim)。MAT v5 の読み手は共通にする (Q12 の `.mat` も使う) | ✅ 12-05 (prs `preview-format-candidates-q1-q2-q4-2026-12-05.md`)。`.smrx` は別の形式で行っていない。MAT v7.3 の `.set` は D2d |
| Q2 | 体積・面・顕微鏡: mgz/mgh・FreeSurfer の面 (annot/curv/pial/inflated)・czi・lif・nd2・oib (OLE の読み手は Q7 と共通)・e2e/fda/fds・xisf | ✅ 12-05 (prs `preview-format-candidates-q1-q2-q4-2026-12-05.md`)。oif は行っていない。lsm は D2c、ims は D2d |
| Q3 | 生命・化学: sam/bam/bai・mzml/mzxml/mgf・fid/1r/2rr・MD の軌跡 (dcd/xtc/trr/Amber nc/lammpstrj)・fchk/wfn/wfx/molden/out・dna/xdna/sbd | ✅ 12-05 (prs `preview-format-candidates-q3-2026-12-05.md`)。`.sbd` は仕様が見つからず行っていない |
| Q4 | 地球科学・GIS: NetCDF-3 (nc/cdf)・GRIB・BUFR・osm/osm.pbf/o5m・las/e57/pts/ptx・MapInfo (tab/mif/mid)・lyrx/aprx・QGIS (qgz/qgs/qml/qlr)・S-57/S-101/BSB/KAP・LandXML | ✅ 12-05 (prs `preview-format-candidates-q1-q2-q4-2026-12-05.md`)。NetCDF-4 は D2d、LAZ は D2c |
| Q5 | CAE・2D CAD・EDA の図面: Fluent cas・ANSYS rst/op2・unv・inp・Nastran bdf・jww/jwc・sfc/p21・sat/sab (一覧)・fcm・Specctra dsn・OASIS・IPC-2581/ODB++ | ✅ 12-05 (prs `preview-format-candidates-q5-q6-q7-2026-12-05.md`)。jwc は仕様も見本も無く行っていない |
| Q6 | 3D・DCC: blend・usda・abc (Ogawa の木)・ma/mb・hip/bgeo・lwo/lws・mtlx・sbs・Live2D の JSON・pdo | ✅ 12-05 (prs `preview-format-candidates-q5-q6-q7-2026-12-05.md`)。pdo は見本も仕様も無く行っていない |
| Q7 | 埋め込みのサムネイル (C): max・sldprt/sldasm/slddrw・ipt/iam/idw・f3d/f3z・skp・rvt/rfa・dwg・mxd・afdesign/afphoto/afpub・fig・cdr/cmx・indd・pub・graffle・fla。OLE (CFB) の読み手を共通に | ✅ 12-05 (prs `preview-format-candidates-q5-q6-q7-2026-12-05.md`)。一部の形式は見本なし |
| Q8 | EDA・計測・車載・PLC・ロボット: Altium・fst/ghw/lxt/lxt2・オシロ (wfm/isf/trc/bin)・MF4/MDF・ROS bag・l5x/l5k/plcopen (ラダー)・jbi/src/mod/ls・slx/mdl・Modelica・XTCE/CCSDS | 未 |
| Q9 | 画像・DTP・映像: mdp・cgm・abr/gbr/gih・idml/sla・JBIG/FAX・aep/aepx・drp・aup/exo・ari・xfl/dir/dcr・mng/jng・ivf | 未 |
| Q10 | 音楽・音声: flp・Studio One song・Pro Tools ptx/ptf・プリセット (fxp/fxb/vstpreset/aupreset/vital/h2p)・ACID の WAV・AAF/OMF・ADM/AMB・PSF のタグ・rcp/r36/g36 (MIDI へ)・mub/pmd | 未 |
| Q11 | 文書・フォント: 一太郎・DVI/XDV・OneNote・WinHelp・lit/lrf/PalmDoc/prc/pml・フォント (eot・pfb/pfa・afm・BDF・pcf・fnt・glyphs・sfd) | 未 |
| Q12 | 図・UML・DB・データ: tldr・xmi/uml/mdj・lmdb・rdata/rds/rda・mat・pbix/pbit・qvd | 未 |
| Q13 | 開発・フォレンジック: folded/speedscope/perf.data/jfr・Perfetto・ミニダンプ/core・MSVC pdb/map・class/dex/odex/vdex/apk/aab/ipa・journal・asl・Prefetch/reg/hive/NTUSER.DAT/$MFT/usn・E01 の頭 | 未 |
| Q14 | ゲーム: uasset/umap・uproject/uplugin・unitypackage・UnityFS・rpgmvp・rvdata2/rxdata・lmu/ldb/lmt・xp3/ks/tjs/rpa/rpy/nsa/sar・ROM (EmulatorJS のコアがあるものは ROM の道、無いものは頭の情報)・セーブとメモリーカード・XTrackCAD | 未 |
| Q15 | サーバーのアーカイブの追い (R2 の続き): shar・hqx・arc・zoo・arj・sit・pak・ISO 9660 の光ディスク (mdf/nrg/cdi/ccd)・msi・pkg (xar)・pst/ost/olm | 未 |
| D1 | 依存の取り込み (R1 と B の行): 許すライセンスのものを 1 つずつ入れ、`pnpm audit` 0・本番の CSP・別のチャンクを確かめる | ✅ 12-05 (prs `preview-format-candidates-d1-2026-12-05.md`)。DuckDB と Typst の付きものを Release の資産にするのは user-actions の U37 |
| D2 | 依存を使うビューア: Lottie/Rive/SVGA・alphaTab・DuckDB・Arrow/Feather・Access (+ eap)・jsroot・PMTiles/MBTiles/MVT/GeoTIFF/GeoPackage・IFC・3DM・Vega・Typst・HWP・CHM (自前の LZX)・SGP4 (R6)・HDF5 の行 (nwb・snirf・h5ad・loom・fast5・NetCDF-4・cgns・MAT v7.3・ims)・WSI と lsm (geotiff)・LAZ・mcap/pod5 (fzstd) | 未 |
| V1 | 束の中で省いた変種 (R5) | 未 |
| S1 | サーバーの行 (記号 S): カメラ RAW の派生・WPS/Works を Office で・Bink を ffmpeg で・PostScript・ディスクイメージ・フォルダの形式 (R2 の Zarr の調べ次第) | 未 |

## 利用者の判断を待つもの

- 条件付きのライセンスの依存: verovio (LGPL-3.0、MEI)・openscad-wasm (GPL-2.0)・webmscore (GPL、MuseScore)・Spine (Spine Runtimes License)・
  bpmn-js/dmn-js/cmmn-js (bpmn.io のライセンス、ロゴを残す条件)・pikchr-wasm (ライセンスの記載なし)・PSF/SID ほかのエミュレータ (GPL が多い)・
  LibreDWG (GPL、DWG を描く)・Ghostscript (AGPL)・LilyPond (GPL、サーバーで動かす)・flif/bpg の復号器。
- 記号 X の行 (research の表)。
