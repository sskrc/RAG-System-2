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
| Q8 | EDA・計測・車載・PLC・ロボット: Altium・fst/ghw/lxt/lxt2・オシロ (wfm/isf/trc/bin)・MF4/MDF・ROS bag・l5x/l5k/plcopen (ラダー)・jbi/src/mod/ls・slx/mdl・Modelica・XTCE/CCSDS | ✅ 12-05 (prs `preview-format-candidates-q8-q11-2026-12-05.md`)。fst・ghw・wfm は 12-07 に足した (W1、prs `preview-format-candidates-v1b-v2a-w1-2026-12-07.md`)。lxt・lxt2 は見本も仕様も無く行っていない |
| Q9 | 画像・DTP・映像: mdp・cgm・abr/gbr/gih・idml/sla・JBIG/FAX・aep/aepx・drp・aup/exo・ari・xfl/dir/dcr・mng/jng・ivf | ✅ 12-05 (prs `preview-format-candidates-q8-q11-2026-12-05.md`)。`.aup`・`.ari` は仕様も見本も無く行っていない |
| Q10 | 音楽・音声: flp・Studio One song・Pro Tools ptx/ptf・プリセット (fxp/fxb/vstpreset/aupreset/vital/h2p)・ACID の WAV・AAF/OMF・ADM/AMB・PSF のタグ・rcp/r36/g36 (MIDI へ)・mub/pmd | ✅ 12-05 (prs `preview-format-candidates-q8-q11-2026-12-05.md`)。PSF と mub の再生は無い |
| Q11 | 文書・フォント: 一太郎・DVI/XDV・OneNote・WinHelp・lit/lrf/PalmDoc/prc/pml・フォント (eot・pfb/pfa・afm・BDF・pcf・fnt・glyphs・sfd) | ✅ 12-05 (prs `preview-format-candidates-q8-q11-2026-12-05.md`)。一部は自作の見本だけ |
| Q12 | 図・UML・DB・データ: tldr・xmi/uml/mdj・lmdb・rdata/rds/rda・mat・pbix/pbit・qvd | ✅ 12-07 (prs `preview-format-candidates-q12-q14-2026-12-07.md`) |
| Q13 | 開発・フォレンジック: folded/speedscope/perf.data/jfr・Perfetto・ミニダンプ/core・MSVC pdb/map・class/dex/odex/vdex/apk/aab/ipa・journal・asl・Prefetch/reg/hive/NTUSER.DAT/$MFT/usn・E01 の頭 | ✅ 12-07 (prs `preview-format-candidates-q12-q14-2026-12-07.md`) |
| Q14 | ゲーム: uasset/umap・uproject/uplugin・unitypackage・UnityFS・rpgmvp・rvdata2/rxdata・lmu/ldb/lmt・xp3/ks/tjs/rpa/rpy/nsa/sar・ROM (EmulatorJS のコアがあるものは ROM の道、無いものは頭の情報)・セーブとメモリーカード・XTrackCAD | ✅ 12-07 (prs `preview-format-candidates-q12-q14-2026-12-07.md`)。Unreal の pak・MV の音声は行っていない |
| Q15 | サーバーのアーカイブの追い (R2 の続き): shar・hqx・arc・zoo・arj・sit・pak・ISO 9660 の光ディスク (mdf/nrg/cdi/ccd)・msi・pkg (xar)・pst/ost/olm | 12-05 実装 (prs `preview-format-candidates-q15-2026-12-05.md`)。12-07 に StuffIt の方式 3・13 と SIT5・PST の ANSI と cyclic (prs `preview-format-candidates-s1-2026-12-07.md`)。画面の確かめ (サーバーが要る) は user-actions の U38 へ移した |
| D1 | 依存の取り込み (R1 と B の行): 許すライセンスのものを 1 つずつ入れ、`pnpm audit` 0・本番の CSP・別のチャンクを確かめる | ✅ 12-05 (prs `preview-format-candidates-d1-2026-12-05.md`)。DuckDB と Typst の付きものを Release の資産にするのは user-actions の U37 |
| D2 | 依存を使うビューア: Lottie/Rive/SVGA・alphaTab・DuckDB・Arrow/Feather・Access (+ eap)・jsroot・PMTiles/MBTiles/MVT/GeoTIFF/GeoPackage・IFC・3DM・Vega・Typst・HWP・CHM (自前の LZX)・SGP4 (R6)・HDF5 の行 (nwb・snirf・h5ad・loom・fast5・NetCDF-4・cgns・MAT v7.3・ims)・WSI と lsm (geotiff)・LAZ・mcap/pod5 (fzstd) | ✅ 12-07 (prs `preview-format-candidates-d2-2026-12-07.md`)。DuckDB と Typst の付きものは U37 |
| V1 | 束の中で省いた変種 (R5) | ✅ 12-07: V1a・V2b (prs `preview-format-candidates-q12-q14-2026-12-07.md`)・V3a と oif (prs `preview-format-candidates-d2-2026-12-07.md`)・V1b・V2a (prs `preview-format-candidates-v1b-v2a-w1-2026-12-07.md`)。耳での確かめは user-actions の U41、本物の見本は U34 へ移した。`.clr`・Vegas・圧縮の DirectX `.x`・CTB の AES の版は行わない (各 prs に理由) |
| S1 | サーバーの行 (記号 S): カメラ RAW の派生・WPS/Works を Office で・Bink を ffmpeg で・PostScript・ディスクイメージ・フォルダの形式 (R2 の Zarr の調べ次第) | 12-07: ディスクイメージ・StuffIt・PST のサーバーの読み手 (prs `preview-format-candidates-s1-2026-12-07.md`)・カメラ RAW 15 種と WPS/Works (prs `preview-format-candidates-v1b-v2a-w1-2026-12-07.md`)・フォルダの形式とディスクイメージの画面の側 (prs `preview-format-candidates-folders-2026-12-07.md`)。dev の画面は user-actions の U38、PostScript (SR-29 で Ghostscript を閉じている) は U39 へ移した。Bink 2 (ffmpeg に復号器が無い)・`.x3f`・`.gpr` (LibRaw が復号できない) は行わない |
| W3 | 数え直しで見つかった拾い漏れ: 一覧の「高」なのにどの kind にも無い拡張子 (W3a 既存のビューアへ: GeoTIFF の `.geotiff` `.cog`・`.tgs`・`.ifczip`・`.gp7`・ILBM・`.nc4`・`.bif`・`.ddb` `.ipc` `.eapx`・dBase のメモ・`.mdoc`・`known_hosts`・`.cal`・`.pro`・`.dem`・`.usd`・刺繍の `.shv` `.csd`・ROM の頭ほか / W3b 新しいビューア: 脚本・Twine・ledger・IDL・`.binpb`・Ion/Smile/FlexBuffers・gcno・Minecraft のパック・sc・Seamly2D・FSB5・logicdata・JBIG2 / W3c サーバー: `.oci`・`.snappy` `.lzo`・`.cso`・`.mds` `.ccd`・`.dsk` `.woz`・`.sea`) | ✅ 12-07 (prs `preview-format-candidates-w3-2026-12-07.md`)。SER/ADV と LEGO は `preview-format-candidates-remaining-2026-12-07.md` へ分けた |

## 終わり (12-07)

12-05 に一時停止し、12-07 に再開して Q12〜Q15・D2・V1・S1 の残りと、数え直しで見つかった拾い漏れ (W3) を取り込んだ。残りのコードの作業は `preview-format-candidates-remaining-2026-12-07.md`。

- 数え直し (`FILE_KIND_EXTENSIONS` と `FILE_NAME_KINDS` への所属。research の 12-05 の表と同じ数え方): 一覧の拡張子 1246 のうち、専用のビューアあり 1002 (12-05 は 581)・
  汎用の経路だけ 96・無し 148。実現性「高」の 729 では 642・35・52。
- 利用者に残すもの: dev の実画面 (U38)・PostScript の判断 (U39)・条件付きのライセンスの依存と X の行 (U40)・耳 (U41)・本物の見本 (U34)・ACE (U36)・DuckDB と Typst の付きもの (U37)。
- 行わないもの: lxt・lxt2 (見本も仕様も無い)・Rigol DS2000 以降と DHO の `.wfm`・Bink 2・`.x3f`・`.gpr`・`ghdl_issue_538.ghw` の長さの決まらない配列・W3 の prs に書いたもの。
