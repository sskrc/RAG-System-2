# 未対応形式のプレビューを足す (2026-12-05)

> **状態 (12-05)**: 実現性「高」の 21 束を全部取り込んだ (コミット e0ba9fb8〜)。残りは 2 つに分けた。
> 利用者の操作 (dev の画面での目の確認・本物のファイルでの確認) は `user-actions-2026-11-24.md` の U33〜U35 へ移した。
> コードの残り (新しい依存が要る形式・サーバーが要る形式・中/低/極低の行・束の中で省いた変種) は
> `preview-format-candidates-remaining-2026-12-05.md`。実装の記録は prs の `preview-format-candidates-2026-12-05.md`。

元の一覧は `preview-format-candidates.md` (docs/ 直下、368 行、実現性 高 221・中 91・低 44・極低 10)。
この文書はその一覧を**実装の束 (ファミリー)** に分け、進み具合を記録する。

## 進め方

- 実現性「高」の行から始める。中・低・極低と、新しい npm 依存が要る行 (下の C)、サーバーが要る行 (下の D) は後の段。
  行わないと決めるのは利用者で、ここでは決めない。
- 1 ファミリー = 1 つのサブエージェント (Sonnet)。サブエージェントは**自分の新しいファイルだけ**を書く
  (`Specialized/Foo.tsx`・`Foo.module.css`・`foo/`)。共有のファイル (`Registry.tsx`・`fileExtensions.ts`・`fileUtils.ts`・
  両方の `translation.json`・`viewerColors.test.ts`・`docs/frontend-preview.md`) は、取りまとめ役が 1 つずつ合わせる。
- 1 回に走らせるのは 3〜4 ファミリー (ホストのメモリ)。波ごとに合わせて、型の検査と番人の試験を流し、コミットする。
- 試験は増やさない (利用者の指示)。確かめるのは `tsc`・lint・既存の番人 (`registry.test`・`viewerColors`・
  `controlNames`・style)・パーサを手元の見本で 1 回流すこと。
- **自作の見本でしか確かめていない形式は ✅ にしない。** 「見本: 自作」と書き、本物のファイルでの確認を user-actions に送る。

## 拡張子の衝突の扱い

一覧の拡張子を `FILE_KIND_EXTENSIONS`・`ROM_SYSTEMS`・一覧の中の重複と突き合わせた (108 行に衝突)。

- **取らない**: `stl` (3D)・`cc` `tsx` `log` `json` `txt` `dat` `xsd` (テキスト)・`gpx` (GPS)・`mid` (MIDI)・`aa` `asf` (音声・動画)・
  `net` `lib` `sym` (EDA)・`pb` (モデル)・`pub` (SSH の公開鍵とテキストのまま、preview-extension-conflicts の判断)・`db` (SQLite)・
  `tar` (アーカイブ)・`iso` `bin` (ROM・ディスク)・`mdl` の Quake 以外・`dxf` (DXF ビューア)・`mot` `sto` `trc` の OpenSim 側。
- **中身を見て分ける (`sniff`)**: 同じ拡張子を複数の行が持つときは、どの行も `sniff` で自分の形式かを答える。
  - `gdf` (BioSig の `GDF ` / GUESS のグラフ)・`xdf` (LSL の `XDF:` / X68000 のディスク)・`atr` (WFDB / Atari のディスク)・
    `gml` (グラフ / 地理の XML)・`graphml` (1 つのグラフビューア)・`opml` (1 つのアウトライン)・`smi` (SAMI の `<SAMI` / SMILES)・
    `sub` (MicroDVD / CD イメージの付属)・`tap` (TAP の試験結果 / NC)・`asc` (PGP の鎧・LTspice・ESRI の格子・CAN のログ)・
    `raw` (LTspice の波形 `Title:`、それ以外は今のまま)・`spc` (SNES の `SNES-SPC700` / GRAMS)・`sdf` (分子のまま・ロボットの `<sdf`・
    遅延の `(DELAYFILE`)・`dts` (音声 / `/dts-v1/`)・`bw` (SGI の画像 / bigWig)・`cube` (体積のまま / `LUT_3D_SIZE`)・
    `amf` (トラッカーのまま / `<amf` の 3D)・`las` (検層の `~V` / 点群)・`sav` `mcr` `pal` `ase` `pat` `c3d` `arc` `dem` `bk2` `scn`。
  - 新しく足す拡張子は `ROM_SYSTEMS` (fileUtils.ts、表の外にあり重複の試験では見えない) も確かめる。

## ファミリーと進み具合

「見本」の欄: 本物 = 公開された実ファイルで確かめた・自作 = 仕様から作った見本だけ・— = まだ。

| 束 | 中身 (一覧の行) | 種類 | 波 | 状態 | 見本 |
| --- | --- | --- | --- | --- | --- |
| P1 生体信号 | BrainVision・GDF・XDF・WFDB・ISHNE | EDF ビューアに読み手を足す | 1 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。WFDB 形式 8/310/311・複数セグメント・BrainVision ASCII・GDF のビット詰めは未対応 | 本物: BrainVision・GDF・XDF・WFDB / 自作のみ: ISHNE |
| P2 医用ボリューム | NRRD・MetaImage・GIFTI・TrackVis/MRtrix | NIfTI ビューアに足す・3D | 3 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。GIFTI は P7a で。NRRD の bzip2・複数ファイル、RGB の軸の色表示は無し | 本物: NRRD・.trk・.tck / 自作のみ: .nhdr・NRRD gzip/ascii・MetaImage (.mha・.mhd+.raw) |
| P3 ゲノム | VCF.gz/BCF・BED/WIG/bigWig・GFF/GTF・系統樹・アライメント | 新 | 2 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した | 本物: VCF.gz・BCF・bigWig・bigBed・BED・bedGraph・WIG・GFF3・GTF・Newick・PhyloXML・NEXUS・Clustal・Stockholm・MSF・MAF / 自作のみ: NHX |
| P4 スペクトル・波形 | AB1/SCF・FCS・JCAMP・GRAMS SPC・地震波形・検層 LAS | 新 | 2 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。DLIS・miniSEED 3・SEG-Y の可変長トレースは無し | 本物: AB1・FCS・JCAMP・SPC・miniSEED・SAC・SEG-Y・LAS / 自作のみ: SCF |
| P5 化学・物理 | VASP/XSF/QE・化学構造式 (CDXML/MRV/RXN/SMILES)・SBML・VOTable・HepMC/LHE/SLHA | 分子ビューアに足す・新 | 3 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。.skc・base64 の CDX は無し・SMILES の配置は 500 件中 35 件が重なる | 本物: VASP・XSF・QE・CDXML・CDX・MRV・RXN・SMILES・SBML・VOTable・HepMC・LHE・SLHA / 自作のみ: InChI・OMEX / 未確認: CDX の電荷・可変セルの XDATCAR・CellML 2.0 |
| P6 地図・軌跡 | TLE/OEM・RINEX/NMEA/UBX・DEM・CityGML/CityJSON・WKT/WKB・IGC・TCX ほか・SIMA・AIS・FlatGeobuf | 地図ビューアに足す | 2 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。軌道は SGP4 でなく二体+J2 の近似 (画面に明記)・GML はポリゴンだけ・RINEX v2 の航法はヘッダだけ | 本物: IGC・NMEA・AIS・TCX・HRM・TLE・OMM JSON・OEM・SP3・CityJSON・FlatGeobuf・BIL/FLT/ASC / 自作のみ: HGT・WKT/WKB・UBX・SIMA・RINEX v3・OMM XML・CityGML |
| P7a 3D モデル | MQO・X・MD2/MD3/MD5/IQM/B3D/MS3D・OFF/SMF/MSH・AMF・VTK XML・IES/LDT | 3D ビューアに足す | 3 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。GIFTI も。バイナリの .x・md5anim・形の無い GIFTI・VTK のポリヘドラは無し | 本物: MD2/MD3/MD5/IQM/B3D/MS3D/OFF/X/AMF (assimp)・MQO・MSH・VTP/VTU/VTR/VTS/VTI/PVD・GIFTI・IES/LDT / 自作のみ: SMF・COFF / 見本なし: MQOZ・zip の AMF・VTM |
| P7b 3D その他 | BVH/AMC/C3D・Gaussian Splatting・IGES/BRep/FCStd (occt) | 新・STEP ビューアに足す | 4 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。C3D のアナログのグラフ・ksplat の圧縮 1/2・spz 版 1 は無し | 本物: BVH・ASF/AMC・C3D・.splat (パースのみ、ガウスの描画は画面で未確認)・IGES・BREP / 自作のみ: .spz・.ksplat / 未実行: FCStd の木 (DOMParser) |
| P8a 画像の復号 | QOI・PCX/SGI/RAS/IFF/PICT・日本のレトロ PC 画像・farbfeld/PFM/DPX/CIN・Aseprite・Pyxel/Piskel | 新 | 1 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。Q0/Q4・MAGIC の .pic・GAL・EDGE は復号しない | 本物: QOI・PCX・SGI・RAS・DPX・farbfeld・PICT 24bit・IFF ILBM・Aseprite・CIN・PFM / 自作のみ: MAG・MAKI・Pi・Piskel・Pyxel・PICT の索引色と JPEG・IFF PBM/EHB |
| P8b 画像の周り | WMF/EMF・パレット・ICC・MPO/JPS・Live/Motion Photo・CHR/NAM・3D LUT・光造形のスライス | 新 | 3 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。.clr・.pwmo・.goo は無し・EMF+ は一覧だけ・CTB v4 以降と暗号化版は情報だけ | 本物: WMF/EMF (描画の見た目は未確認)・ASE・GPL・ICC・MPO・Motion Photo・.cube・.csp・.cbddlp・.sl1s・.bgcode / 自作のみ: ACO・ACT・JASC-PAL・.3dl・.livp・NES タイル / 見本なし: RIFF PAL・.emz・.look・.ctb・JPS/PNS |
| P9a 回路・製造 | Gerber 単体・HP-GL・SPICE/LTspice・LEF/DEF・Liberty/SPEF・sigrok/Saleae・NC/APT・Fritzing | 既存に足す・新 | 4 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。.logicdata・EasyEDA の図・Fritzing の部品の絵・LTspice のシンボルの形は無し。既存の G-code ビューアは押し出しの無い切削を描かない (nc/ngc が空に見える) ので .cnc/.tap は回路のビューアへ。G-code ビューアの直しは後の段 | 本物: Gerber・HP-GL・APT・LTspice asc/asy/raw・SPICE・LEF/DEF・Liberty・Fritzing・sigrok / 自作のみ: Excellon・G-code・SPEF・SDF・fzp/fzpz・EasyEDA・Saleae .sal |
| P9b 組み込み・車載 | FPGA ビットストリーム・Intel HEX/S-rec・UF2・SVD・Device Tree・DBC/ARXML・BLF・A2L・URDF・ULog・FMU | 新 | 4 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。BLF の LIN/FlexRay/Ethernet は件数だけ・xacro のマクロは展開しない | 本物: SVD・DTS・DBC・ARXML・BLF・ASC・TRC v2.1・A2L・URDF・xacro・SDF・MJCF・ULog・FMU / 自作のみ: Intel HEX・S-record・TI-TXT・UF2・.bit・.jed・SVF・XSVF・DTB・tlog・.sof / 見本なし: .rbf・TRC v1 |
| P10 編集・DAW のプロジェクト | Premiere・FCPXML・EDL/OTIO・YMM4・Kdenlive/MLT・Nuke・CDL・Ableton・REAPER・DAWproject | 新 (タイムライン) | 4 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。Vegas は無し | 本物: EDL・ALE・OTIO・FCPXML・ymmp・Kdenlive・OpenShot・REAPER・DAWproject・Nuke / 自作のみ: Ableton のクリップ・CDL / 見本なし: Premiere・.alc・.adg |
| P11 音声の復号 | SF2/SFZ/DLS・IR・BRSTM/ADX/HCA ほか・SPHERE/IRCAM ほか・TextGrid/ELAN | 新 | 5 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。HCA の復号・Wwise の Vorbis/Opus/IMA・.gig の再生・暗号化 ADX・shorten の SPHERE は無し (ヘッダだけ) | 本物: SF2・TextGrid / 自作のみ (定数は libsndfile・vgmstream の実装と突き合わせ): sf3・sfz・dls・eaf・lab・sph・ircam・paf・pvf・avr・sd2・htk・brstm・adx・awb・acb・wem・bnk・hca・IR / 未確認: bcstm・bfstm |
| P12 譜面・字幕 | ChordPro・BMS・StepMania・TJA・SUS・Chart・Kern・KAR/CD+G・MML・放送字幕 | 新 | 5 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。.kar は歌詞の表示だけ (MIDI の再生は別)・TJA の #SCROLL は印だけ・BMS の #RANDOM は最初の枝・MCC は 608 だけ | 本物: ChordPro・BMS/PMS・bmson・SM/SSC・TJA・SUS・USC・.chart・kern・MML・SCC・SAMI・VobSub .idx・PGS .sup / 自作のみ: SBV・MicroDVD・.kar・.cdg・MCC / 未実行: TTML (node に DOMParser が無い) |
| P13 文書 | RST・Org・Wiki/man・Texinfo/DocBook・文献・ENEX・Obsidian Canvas・OPML/マインドマップ・AbiWord・XPS・HWPX | 新 | 5 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。HTML を作らず型付きの木から React の要素にする (DOMPurify 不要)。旧 .hwp・BSD mdoc の man・XPS のフォント実体とグラデーションは無し | 本物: RST・Org・MediaWiki・Creole・Textile・POD・man・Texinfo・DocBook・BibTeX・OPML / 自作のみ: RIS・ENW・NBIB・CSL・Canvas・FreeMind・XMind・SimpleMind・MindManager・XPS・AbiWord・HWPX・ENEX |
| P14 図・グラフ | GraphML/GEXF/GML/Pajek/Cytoscape/yEd・Dia・WaveDrom・Ditaa | 新 | 5 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。WaveDrom の reg (bit field)・.paj の複数ネットワーク・Dia の円弧とベジェは無し | 本物: GEXF・GML・GraphML・yEd・Pajek・GDF・Cytoscape.js・Dia・WaveDrom・Ditaa / 見本なし: .cys・CX・Dia の gzip |
| P15 データ | Avro・dBase・SPSS・SAS・Stata・ARFF・MessagePack/CBOR/BSON・TSV/PSV・Tableau | 新 (表) | 1 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。ORC・Ion・Smile・FlexBuffers は無し | 本物: Avro・dBase・SPSS・SAS・Stata / 自作のみ: ARFF・TSV/PSV/FWF・MessagePack・CBOR・BSON・UBJSON・Tableau・dBase の .dbt と Shift_JIS・SAS RDC |
| P16 開発 | V8 プロファイル・pprof・カバレッジ・試験結果・SBOM・Source Map・OpenAPI/GraphQL・Terraform・EVTX・バイトコード | 新 | 2 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。gcda/gcno・tfplan・旧 EVT・retained size は無し | 本物: cpuprofile・heapprofile・pprof・lcov・gcov・JUnit・CycloneDX・SPDX tag-value・Source Map・OpenAPI・AsyncAPI・GraphQL・EVTX・pyc / 自作のみ: JaCoCo・TRX・TAP・tfstate・luac・beam・heapsnapshot |
| P17 セキュリティ・通信 | PKCS#12/JKS・CRL/PKCS#7・OpenPGP・PuTTY/known_hosts・JWT・KeePass・VPN・ショートカット・YARA/Sigma・Fiddler/Charles・WARC・HL7/CDA・TNEF・DNS ゾーン | 新 (既存の証明書・HAR は props で中身を受けないので自前) | 3 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。PKCS#12 の復号は crypto.subtle が要り平文 HTTP の dev では不可・旧 PBE は復号しない・Charles のバイナリ .chls は無し | 本物: PKCS#12・JKS・BKS・CRL・PKCS#7・OCSP・KDBX・KDB・1pux・LNK・YARA・Sigma・chlsj・WARC・CDA・TNEF・HL7・PGP・known_hosts・ppk / 自作のみ: SAZ・ovpn・wg・zone・STIX・OpenIOC / 見本なし: Charles XML・.desktop・.webloc |
| P18 ゲームの資産 | Godot・Tiled/LDtk・WAD/BSP/VPK/VTF・NBT/schematic・ROM パッチ・TAS・PICO-8/TIC-80・仮想マシンの設定・レトロのディスクイメージ | 新 | 5 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。`.p8.png` は画像の kind にも入れ、プレビューの本体だけ PICO-8 で開く。.scn はヘッダだけ・PICO-8 の pxa・.ldtkl・Quake 2/BSP2 は無し | 本物: Godot・Tiled・LDtk・Freedoom の WAD・PICO-8 (.p8・.p8.png) / 自作のみ: zip・VPK・PCK・NBT 系・VTF・VMT・BSP・MDL・ディスク全般・パッチ・リプレイ・VM・TIC |
| P19a 盤上のゲーム | チェス・囲碁・将棋・麻雀・クロスワード | 新 | 1 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。KIF/KI2 の変化手順は件数だけ | 本物: PGN・NGF・KI2・CSA・JKF・天鳳 mjlog・PUZ・IPUZ・JPZ / 自作のみ: KIF・FEN/EPD・SFEN/USI・天鳳 JSON・SGF・GIB・UGF・mjai |
| P19b 趣味のデータ | GEDCOM・OuDia・レシピ・会計・旧予定表/LDIF・折り紙・刺繍・編み図 | 新 | 2 | 取り込み済み (12-05)。画面と本物のファイルでの確認は user-actions の U33・U34 へ移した。刺繍の HUS/VIP・.knt/.knit/.origami は無し | 本物: GEDCOM・OuDia・Cooklang・OFX/QFX・MT940・Beancount・FOLD・CP・DST/EXP/JEF/SEW/PES/PEC/XXX / 自作のみ: Shift_JIS の GEDCOM・Meal-Master・mx2・schema.org・QIF・camt.053・GnuCash・vcs・LDIF・OXS / 見本なし: ANSEL・.gedx・VP3 |

### 後の段

- **C 新しい依存が要る**: Lottie/Rive/SVGA/Spine・Guitar Pro/Power Tab/TuxGuitar (alphaTab)・MEI/MuseScore (verovio)・DuckDB・Arrow・
  Access・ROOT・PMTiles/MVT/GeoTIFF/GeoPackage・IFC・3DM・OpenSCAD・BPMN・Vega・Typst・Pikchr・SID/YM ほかのレトロ音源・CHM・HWP (旧形式)。
  取りまとめ役がコンテナで 1 つずつ入れ、`pnpm audit` を通す。WASM は `public/libs/` に置く。
- **D サーバーが要る**: zst/xz/lz4 の圧縮・jar/whl ほかのパッケージ (アーカイブの一覧)・CBT・Anki・Zarr (フォルダ)。
- 中・低・極低の行 (一覧の 147 行)。
