# ブラウザプレビュー対応候補ファイル形式一覧

本ドキュメントは、現在未対応のファイル形式のうち、ブラウザプレビューに対応させると有用・面白い形式を分野横断で網羅的にリストアップしたものである。

- **除外対象**: [`frontend-preview.md`](./frontend-preview.md) および `apps/frontend-web/src/utils/fileExtensions.ts` / `Viewers/Registry.tsx` で既に対応済みの形式（例: `edf`/`bdf`, `nii`/`nii.gz`, `dcm`, `fits`, `vcd`, `pcap`/`pcapng`, `pdb`/`cif`/`sdf`, `fasta`/`fastq`/`gb`, `s1p`–`s8p`, `gpx`/`kml`/`shp`/`fit`, `stp`/`dxf`/`gds`/`kicad_*`, `psd`/`xcf`/`kra`/`clip`/`procreate`, `mid`/`musicxml`/`vsqx`/`ust`, `mod`/`xm`/`vgm`/`nsf`/`spc`, `parquet`/`sqlite`, `onnx`/`gguf`/`safetensors` 等）は除外している。
- **方針**: 実用性の高いメジャー形式だけでなく、実現性が低いもの、超マイナーな形式、特定ソフト専用のプロプライエタリ形式、学術・産業・趣味のニッチ形式まで広く収集している。
- **実現性の目安**:
  - **高**: テキスト/JSON/XML/オープンなバイナリ仕様で、JS/WASM ライブラリが既存または軽量パーサで実装可能
  - **中**: 仕様公開だが複雑、または C/C++/Rust 実装の WASM 化・サーバー側変換が必要
  - **低**: プロプライエタリ仕様・一部リバースエンジニアリング・巨大ランタイムが必要
  - **極低**: 非公開バイナリ仕様、独自エンジンの完全再現が必要、または法的/技術的障壁が高い

---

## 1. 医療・脳波・神経科学・生体信号

既対応の `edf` / `bdf` / `nii` / `dcm` / `bval` / `bvec` 以外の生体信号・医用画像・臨床データ形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.vhdr` `.vmrk` `.eeg` | BrainVision (Brain Products) | 脳波 (EEG) データの定番3点セット。ヘッダ・イベントマーカー・多チャネル波形表示 | 高 |
| `.set` `.fdt` | EEGLAB (MATLAB) | 脳波解析ツール EEGLAB のデータセット。チャネル配置図 (トポグラフィ) と波形・イベント表示 | 中 |
| `.fif` | Elekta / Neuromag FIFF (MNE-Python) | MEG / EEG 計測の標準形式。センサ配置、多チャネル波形、メタデータ表示 | 中 |
| `.gdf` | General Data Format (BioSig) | EDF の後継となる生体信号汎用形式。EEG / ECG / EOG 波形とイベントコード表示 | 高 |
| `.cnt` | Neuroscan / ANT Neuro CNT | 脳波計の連続記録データ。チャネル波形・トリガーイベント表示 | 中 |
| `.mff` | EGI / Magstim MFF | 高密度脳波計 (Net Station) のパッケージ形式。XMLメタデータと信号波形 | 中 |
| `.xdf` | Extensible Data Format (LSL) | Lab Streaming Layer のマルチモーダル同期収録形式 (EEG + 視線 + モーション等) | 高 |
| `.nwb` | Neurodata Without Borders | 神経科学の標準 HDF5 ベース形式。スパイク列・カルシウムイメージング・LFP・行動データ | 中 |
| `.abf` | Axon Binary Format (pCLAMP) | パッチクランプ等の電気生理学データ。スウィープ波形・プロトコル情報表示 | 中 |
| `.smr` `.smrx` | Spike2 (CED) | 神経生理・電気生理の記録データ。波形・スパイクマーカー表示 | 低 |
| `.acq` | AcqKnowledge (BIOPAC) | 心電・筋電・皮膚電位・呼吸等の生理計測データ。多チャネル波形表示 | 低 |
| `.plx` `.pl2` `.nex` `.nex5` | Plexon / NeuroExplorer | 単一神経細胞スパイク記録・LFPデータ。ラスタープロット・波形表示 | 低 |
| `.snirf` `.nirs` | SNIRF / HOMER (fNIRS) | 近赤外分光法 (光トポグラフィ) 脳機能計測データ。HbO/HbR 波形とプローブ配置 | 中 |
| `.hea` `.atr` | WFDB (PhysioNet) | 心電図 (MIT-BIH 等) のヘッダ・アノテーション・信号データ。拍動ラベル付き波形 | 高 |
| `.scp` | SCP-ECG | 標準化心電図プロトコル (ISO 11073)。12誘導心電図グリッド表示 | 中 |
| `.ishne` | ISHNE Holter ECG | ホルター心電図の標準形式。長時間ECG波形のスクロール表示 | 高 |
| `.mfer` | MFER (Medical Waveform Format) | 日本発の医用波形標準規格 (ISO 22077)。12誘導心電図・脳波等の波形表示 | 中 |
| `.nrrd` `.nhdr` | Nearly Raw Raster Data | 3D Slicer 等で使われる医用ボリューム画像。3断面スライス表示 | 高 |
| `.mha` `.mhd` | MetaImage (ITK) | 医用画像解析ライブラリ ITK のボリューム形式。3断面表示 | 高 |
| `.mgz` `.mgh` | FreeSurfer Volume | 脳MRI解析 FreeSurfer のボリュームデータ。3断面・皮質ラベル表示 | 中 |
| `.gii` | GIFTI | 脳皮質サーフェスメッシュ形式。3D 脳表レンダリング・スカラーマップ表示 | 高 |
| `.annot` `.curv` `.pial` `.inflated` | FreeSurfer Surface | 脳皮質サーフェス・溝回曲率・領域分割データ。3D 脳表プレビュー | 中 |
| `.trk` `.tck` | TrackVis / MRtrix Tractography | 拡散MRIトラクトグラフィ (白質神経線維束)。3D ファイバー描画 | 高 |
| `.svs` `.ndpi` `.scn` `.mrxs` `.vms` `.bif` | 全スライド画像 (WSI / デジタル病理) | Aperio / Hamamatsu / Leica / 3DHISTECH のギガピクセル病理標本。ディープズーム表示 | 中 |
| `.czi` `.lif` `.nd2` `.oib` `.oif` `.lsm` `.ims` | 共焦点・蛍光顕微鏡画像 | Zeiss / Leica / Nikon / Olympus / Imaris の多次元 (Z/T/C) 顕微鏡画像 | 中 |
| `.e2e` `.fda` `.fds` `.img` (OCT) | 眼科 OCT 画像 (Heidelberg / Topcon) | 網膜断層像 (OCT) と眼底写真の連動表示 | 低 |
| `.hl7` `.cda` | HL7 v2 / CDA / FHIR | 電子カルテ・検査結果・処方箋の医療情報交換形式。構造化テーブル・タイムライン表示 | 高 |
| `.c3d` | Coordinate 3D (Biomechanics) | 歩行解析・動作解析の3Dマーカー座標・床反力・筋電データ。3Dスティック図再生 | 高 |
| `.trc` `.mot` `.sto` `.osim` | OpenSim (生体力学) | 筋骨格モデル・関節角度・マーカー軌跡の3Dアニメーション・グラフ表示 | 中 |

---

## 2. 生命科学・バイオインフォマティクス・化学・創薬

既対応の `fasta`/`fastq`/`gb` および `pdb`/`cif`/`sdf`/`mol`/`mol2`/`pqr`/`gro`、`cube` 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.sam` `.bam` `.cram` `.bai` | Sequence Alignment/Map | 次世代シーケンサ (NGS) のリード配列アライメント。IGV風ゲノムブラウザ表示 | 中 |
| `.vcf.gz` `.bcf` | Variant Call Format | ゲノム変異 (SNP / Indel) 一覧。染色体別分布・アレル頻度・アノテーション表 | 高 |
| `.bed` `.bedgraph` `.bigwig` `.bw` `.bigbed` `.bb` `.wig` | UCSC ゲノムトラック形式 | ゲノム領域・カバレッジ・ChIP-seq ピーク等のトラック波形表示 | 高 |
| `.gff` `.gff3` `.gtf` | General Feature Format | 遺伝子・エクソン・イントロン構造アノテーション。ゲノムトラック描画 | 高 |
| `.ab1` `.abi` `.scf` | Sanger シーケンス波形 | キャピラリーシーケンサの4色クロマトグラム波形・塩基コール・品質値表示 | 高 |
| `.nwk` `.newick` `.nex` `.nexus` `.phyloxml` `.nhx` | 系統樹 (Phylogenetic Tree) | 生物の進化系統樹。分岐長・ブートストラップ値付きツリー描画 (放射状/矩形) | 高 |
| `.aln` `.clustal` `.sto` `.stockholm` `.maf` `.msf` | マルチプルシーケンスアライメント | Clustal / Pfam 等の多重配列整列。保存度カラーリング・コンセンサスロゴ表示 | 高 |
| `.fcs` `.lmd` | Flow Cytometry Standard | フローサイトメトリー細胞計測データ。散布図 (Dot/Contour Plot)・ヒストグラム・ゲーティング | 高 |
| `.mzml` `.mzxml` `.mgf` `.raw` (Thermo) `.d` (Agilent) | 質量分析 (LC-MS / GC-MS) | クロマトグラム (TIC/BPC) と MS1/MS2 マススペクトル表示 | 中 |
| `.jdx` `.dx` `.jcamp` | JCAMP-DX | 赤外 (IR)・ラマン・NMR・UV-Vis 等の分光スペクトル標準形式。スペクトルグラフ描画 | 高 |
| `.fid` `.1r` `.2rr` `.nmr` `.mnova` | NMR データ (Bruker / JEOL / MestReNova) | 核磁気共鳴の FID 波形・1D/2D スペクトル表示 | 低 |
| `.spc` (Thermo Galactic) | GRAMS/AI スペクトル | 分光器 (IR/ラマン/蛍光等) のバイナリスペクトルデータ。波形表示 | 高 |
| `.cdx` `.cdxml` `.skc` `.mrv` `.rxn` `.smiles` `.smi` `.inchi` | 化学構造式・反応式 | ChemDraw / Marvin / SMILES 等の2D構造式・化学反応スキーム描画 | 高 |
| `.dcd` `.xtc` `.trr` `.nc` (Amber) `.lammpstrj` | 分子動力学 (MD) トラジェクトリ | GROMACS / NAMD / AMBER / LAMMPS の分子運動軌跡。3Dアニメーション再生 | 中 |
| `.fchk` `.wfn` `.wfx` `.molden` `.out` (Gaussian/ORCA) | 量子化学計算結果 | 分子軌道 (HOMO/LUMO)・振動モードアニメーション・最適化エネルギー収束グラフ | 中 |
| `.vasp` `POSCAR` `CONTCAR` `XDATCAR` `.xsf` `.pw` | 第一原理計算 (VASP / Quantum ESPRESSO) | 結晶構造・スーパーセル・電荷密度・バンド構造プロット | 高 |
| `.sbml` `.cellml` `.sedml` `.omex` | システム生物学モデル | 代謝経路・シグナル伝達ネットワークのグラフ描画と数式一覧 | 高 |
| `.h5ad` `.loom` | 単一細胞 RNA-seq (AnnData) | scRNA-seq の UMAP/t-SNE 散布図・遺伝子発現量・メタデータ統計 | 中 |
| `.dna` (SnapGene) `.xdna` `.sbd` | プラスミド・クローニングマップ | SnapGene 等のベクターマップ (環状DNA・制限酵素サイト・プライマー表示) | 中 |
| `.pod5` `.fast5` | Oxford Nanopore 生シグナル | ナノポアシークエンサの電流シグナル (squiggle) 波形表示 | 低 |

---

## 3. 物理・天文・気象・地球科学・地震・海洋

既対応の `fits`/`fts` 以外の科学・地球・宇宙データ形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.nc` `.nc4` `.cdf` | NetCDF-3 / NetCDF-4 | 気象・海洋・大気科学の多次元格子データ。変数一覧・緯度経度マップ・スライス表示 | 中 |
| `.grib` `.grib2` `.grb` `.grb2` | WMO GRIB / GRIB2 | 気象庁・NOAA・ECMWF 等の数値予報データ。気圧等圧線・風向風速ベクトル・気温ヒートマップ | 中 |
| `.bufr` | WMO BUFR | 気象観測報 (地上・高層・衛星) のバイナリ形式。観測値テーブル・地点マップ | 低 |
| `.mseed` `.miniseed` `.seed` `.sac` `.segy` `.sgy` | 地震波形・反射法地震探査 | MiniSEED / SAC (地震計波形・スペクトログラム)、SEG-Y (地下地層断面図) | 高 |
| `.win` `.win32` | WIN / WIN32 地震波形 | 日本の大学・防災科研等で標準の地震波形フォーマット。多点波形表示 | 中 |
| `.root` | CERN ROOT | 高エネルギー物理 (LHC等) のデータ形式。TTree テーブル・1D/2Dヒストグラム描画 (JSROOT) | 高 |
| `.hepmc` `.lhe` `.slha` | 粒子物理イベントデータ | 衝突イベントの粒子崩壊ツリー・運動量分布表示 | 高 |
| `.vtu` `.vtp` `.vti` `.vtr` `.vts` `.vtm` `.pvd` | VTK XML (ParaView) | 有限要素法・CFD の非構造格子・流体場・カラーコンター・ベクトル場3D表示 (vtk.js) | 高 |
| `.cgns` `.cas` `.dat` (Fluent) `.foam` `.ensight` | CFD 流体解析結果 | OpenFOAM / ANSYS Fluent / CGNS のメッシュ・流速・圧力場可視化 | 低 |
| `.odb` `.rst` `.op2` `.unv` `.inp` (Abaqus) `.bdf` (Nastran) | 構造解析 (FEA) データ | Abaqus / ANSYS / Nastran のメッシュ・応力コンター・変形アニメーション | 低 |
| `.las` (Well Log) `.dlis` | 物理検層ログ (石油・地熱・地質) | ボーリング孔の深度別検層曲線 (ガンマ線・比抵抗・音波等) のマルチトラック表示 | 高 |
| `.vot` `.votable` | IVOA VOTable | 仮想天文台 (Virtual Observatory) の星表・カタログ XML。テーブルと天球散布図 | 高 |
| `.ser` `.adv` | 天体撮影動画 (惑星・太陽) | 16bit 無圧縮天体動画フォーマット。フレーム送り・ヒストグラムストレッチ表示 | 高 |
| `.xisf` | PixInsight XISF | 天体画像処理ソフト PixInsight のネイティブ形式。STFストレッチ・FITSキーワード表示 | 中 |
| `.tle` `.3le` `.oem` `.omm` | 衛星軌道要素 (Two-Line Element) | 人工衛星の軌道計算・地球上リアルタイム軌道プロット (satellite.js) | 高 |
| `.rinex` `.rnx` `.obs` `.nav` `.sp3` | GNSS / GPS 生観測データ | 衛星配置図 (スカイプロット)・SNR・疑似距離グラフ表示 | 高 |
| `.arff` | Weka ARFF | 機械学習・データマイニング用データセット形式。属性統計・テーブル表示 | 高 |

---

## 4. GIS・地理空間・測量・点群・航空・海事

既対応の `gpx`/`kml`/`kmz`/`geojson`/`topojson`/`shp`/`fit` 以外の空間データ形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.gpkg` | GeoPackage (OGC) | SQLite ベースの次世代 GIS 標準。ベクターレイヤー・ラスタータイルの地図描画 | 高 |
| `.fgb` | FlatGeobuf | クラウド最適化高速ベクター GIS 形式。Range リクエストによる空間インデックス地図描画 | 高 |
| `.pmtiles` `.mbtiles` | PMTiles / MBTiles | 単一ファイル地図タイルアーカイブ。MapLibre GL JS によるベクター/ラスター地図表示 | 高 |
| `.pbf` `.mvt` | Mapbox Vector Tile | ベクタータイルのレイヤー・フィーチャ・属性インスペクタ表示 | 高 |
| `.osm` `.osm.pbf` `.o5m` | OpenStreetMap データ | ノード・ウェイ・リレーションの地図描画とタグ検索 | 中 |
| `.geotiff` `.cog` | Cloud Optimized GeoTIFF | 地理参照付き衛星画像・標高データ (DEM)。地図オーバーレイ・バンド合成・陰影起伏表示 | 高 |
| `.asc` (ESRI ASCII Grid) `.dem` `.hgt` (SRTM) `.bil` `.flt` | 数値標高モデル (DEM) | 標高データのカラーマップ・等高線・3D地形レンダリング | 高 |
| `.las` `.laz` `.copc.laz` `.e57` `.pts` `.ptx` | LiDAR 3D 点群データ | 航空測量・地上レーザースキャナ点群。色・強度・分類・標高カラーリングの3D表示 (Potree等) | 中 |
| `.tab` `.mif` `.mid` (MapInfo) | MapInfo GIS | ベクターレイヤーと属性テーブルの地図表示 | 中 |
| `.gdb` (File Geodatabase) `.lyr` `.lyrx` `.aprx` `.mxd` | Esri ArcGIS 形式 | ArcGIS のジオデータベース・マッププロジェクト構成表示 | 低 |
| `.qgz` `.qgs` `.qml` (QGIS) `.qlr` | QGIS プロジェクト / スタイル | レイヤー構成・座標参照系・スタイル定義の可視化 | 中 |
| `.gml` `.citygml` `.city.json` | GML / CityGML / CityJSON | 3D都市モデル (PLATEAU 等)。建物の3D表示と属性インスペクション | 高 |
| `.wkt` `.wkb` `.ewkb` | Well-Known Text / Binary | ジオメトリ文字列・バイナリの地図プロットと座標系情報表示 | 高 |
| `.s57` `.000` `.s101` `.bsb` `.kap` | 電子海図 (ENC / BSB) | IHO S-57 / S-101 航海用電子海図。水深・航路標識・海岸線の表示 | 低 |
| `.igc` | IGC フライトログ | グライダー・パラグライダーの3D飛行軌跡・高度・バリオメーターグラフ表示 | 高 |
| `.tcx` `.crs` `.hrm` `.pwx` | スポーツ・GPS ログ | Garmin TCX / Polar / TrainingPeaks のルート地図＋心拍・パワー・ケイデンスグラフ | 高 |
| `.nmea` `.nmea0183` `.ubx` | GPS 生ログ (NMEA / u-blox) | センテンス一覧・軌跡マップ・測位精度 (HDOP/衛星数) グラフ | 高 |
| `.sim` `.apa` `.sima` | SIMA 測量データ | 日本の公共測量で標準の座標・画地データ。座標プロット・求積図・面積一覧表示 | 高 |
| `.landxml` `.xml` (LandXML) | LandXML | 土木・測量・道路線形 (縦断・横断・TINサーフェス) の2D/3D表示 | 中 |
| `.ais` | AIS 船舶位置ログ | 船舶自動識別装置のメッセージデコード・航跡マップ表示 | 高 |

---

## 5. 3D・VFX・アニメーション・CG・デジタルスカルプト

既対応の `glb`/`gltf`/`obj`/`fbx`/`stl`/`ply`/`3ds`/`3mf`/`usdz`/`dae`/`pcd`/`xyz`/`vtk`/`wrl`/`vrm`/`x3d`/`vox`/`pmx`/`pmd`/`vmd`/`vpd` 以外の3D・CG形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.blend` | Blender プロジェクト | シーンツリー・オブジェクト一覧・メッシュ抽出3D表示・埋め込みサムネイル | 中 |
| `.usd` `.usda` `.usdc` | OpenUSD (Pixar) | テキスト/バイナリ USD のシーングラフ・3Dレンダリング・バリアント切替 | 中 |
| `.abc` (Alembic) | Alembic 3D キャッシュ | ジオメトリキャッシュの3D再生 (※既存の ABC 楽譜とは中身スニッフで共存可能) | 中 |
| `.splat` `.ksplat` `.spz` (3DGS) | 3D Gaussian Splatting | 3Dガウシアンスプラッティングのリアルタイム WebGL/WebGPU レンダリング | 高 |
| `.bvh` `.amc` `.asf` `.c3d` | モーションキャプチャ | 骨格アニメーション (Biovision Hierarchy / Acclaim) の3Dスティック再生・タイムライン | 高 |
| `.ma` `.mb` | Autodesk Maya | `.ma` は ASCII シーングラフ解析・ノード一覧、`.mb` はバイナリチャンク・サムネイル抽出 | 低 |
| `.max` | Autodesk 3ds Max | OLE2 構造から埋め込みサムネイル・シーン統計・使用プラグイン/テクスチャ一覧を抽出 | 低 |
| `.c4d` | Cinema 4D | 埋め込みプレビュー画像・オブジェクト階層メタデータ抽出 | 低 |
| `.hip` `.hiplc` `.hipnc` `.bgeo` `.bgeo.sc` | SideFX Houdini | `.bgeo` ジオメトリの3D表示、`.hip` ノードネットワーク構造の簡易表示 | 低 |
| `.ztl` `.zpr` | Pixologic ZBrush | 埋め込みサムネイル・サブツール情報表示 | 極低 |
| `.lwo` `.lws` | LightWave 3D | メッシュ・サーフェス3D表示 | 中 |
| `.mqo` `.mqoz` | Metasequoia (メタセコイア) | 日本で人気の3Dモデラー形式。テキストベースのメッシュ・材質を3D表示 | 高 |
| `.x` (DirectX) | DirectX X-File | テキスト/バイナリ DirectX 3Dモデルのメッシュ・アニメーション表示 | 高 |
| `.md2` `.md3` `.md5mesh` `.md5anim` `.iqm` `.b3d` `.ms3d` | レトロ/インディーゲーム3Dモデル | Quake / Doom 3 / Blitz3D / MilkShape モデルの3D表示とアニメーション再生 | 高 |
| `.off` `.smf` `.msh` (Gmsh) | 学術・計算幾何メッシュ | Object File Format / Gmsh メッシュの3D表示・ワイヤーフレーム・品質可視化 | 高 |
| `.vdb` | OpenVDB ボリューム | 煙・炎・雲などのスパースボクセルデータのボリュームレンダリング・スライス表示 | 中 |
| `.mtlx` | MaterialX | オープンなマテリアル・シェーダーグラフのノード図とスフィアプレビュー | 中 |
| `.sbs` `.sbsar` | Substance Designer / Painter | マテリアルグラフ・パラメータ付きテクスチャプレビュー | 極低 |
| `.ies` `.ldt` | 照明配光データ (IES / EULUMDAT) | 照明器具の配光曲線 (極座標グラフ) と壁面照射シミュレーション表示 | 高 |
| `.cube` (LUT) `.3dl` `.csp` `.look` | 3D LUT (カラールックアップテーブル) | カラーグレーディング用 LUT の3D色空間キューブ可視化とサンプル画像適用プレビュー (※既対応の Gaussian `.cube` とはヘッダで判別可) | 高 |
| `.live2d` `.moc` `.moc3` `.model3.json` `.motion3.json` | Live2D Cubism | 2Dアバターモデルのテクスチャ・パーツ・モーション再生 | 低 |
| `.skel` `.atlas` (Spine) | Esoteric Spine 2D アニメーション | スケルトン・ボーン・アニメーション再生プレビュー | 高 |
| `.riv` | Rive インタラクティブアニメーション | `@rive-app/canvas` によるステートマシン付きベクターアニメーション再生 | 高 |
| `.lottie` `.tgs` | Lottie / Telegram Animated Sticker | Lottie-web によるベクターアニメーション再生・タイムライン操作・レイヤー確認 | 高 |
| `.svga` | SVGA アニメーション | モバイルアプリ向けベクター/スプライトアニメーション再生 | 高 |

---

## 6. CAD・CAM・BIM・建築・土木・製造

既対応の `stp`/`step`/`dxf`/`gcode`/`gc`/`nc`/`ngc` 以外の設計・製造形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.dwg` | AutoCAD DWG | 2D/3D図面ビューア (LibreDWG WASM 等)。レイヤー・レイアウト・ブロック表示 | 中 |
| `.iges` `.igs` | IGES (3D CAD 中間形式) | OpenCASCADE WASM でメッシュ化して3D表示 | 高 |
| `.brep` `.brp` | OpenCASCADE BRep | B-Rep ソリッドモデルの3D表示 | 高 |
| `.sat` `.sab` | ACIS 3D CAD | ソリッドモデリングカーネル形式の3D表示 | 低 |
| `.x_t` `.x_b` | Parasolid | SolidWorks / NX 等のカーネル形式 | 極低 |
| `.sldprt` `.sldasm` `.slddrw` | SOLIDWORKS | 埋め込みプレビュー画像・BOM/カスタムプロパティ・テッセレーションメッシュ抽出 | 低 |
| `.ipt` `.iam` `.idw` | Autodesk Inventor | 埋め込みサムネイル・パーツメタデータ抽出 | 低 |
| `.catpart` `.catproduct` `.prt` (NX/Creo) `.asm` | CATIA / Siemens NX / PTC Creo | メタデータ・埋め込みサムネイル表示 | 極低 |
| `.f3d` `.f3z` | Autodesk Fusion 360 | アーカイブ内の設計ツリー・サムネイル・BRep/メッシュ抽出 | 低 |
| `.fcstd` | FreeCAD | ZIP内の `Document.xml` / BRep / サムネイルを解析して3D表示 | 高 |
| `.scad` | OpenSCAD | コード編集＋OpenSCAD WASM によるリアルタイム3Dプレビュー | 高 |
| `.3dm` | Rhinoceros 3D (OpenNURBS) | `rhino3dm.js` (公式 WASM) による NURBS / メッシュ / レイヤー3D表示 | 高 |
| `.skp` | SketchUp | 埋め込みサムネイル・3Dモデル表示 | 低 |
| `.ifc` `.ifczip` `.ifcxml` | IFC (BIM 標準) | `web-ifc` (WASM) による建築BIMモデルの3D表示・階別スライス・空間ツリー・属性表 | 高 |
| `.rvt` `.rfa` `.nwd` `.nwc` | Autodesk Revit / Navisworks | OLE2 埋め込みサムネイル・BasicFileInfo メタデータ表示 | 極低 |
| `.jww` `.jwc` | Jw_cad | 日本の建築・設備業界で圧倒的シェアの2D CAD。独自バイナリを解析して2D図面表示 | 中 |
| `.sfc` `.p21` | SXF (CADデータ交換標準) | 日本の公共事業 (CALS/EC) 標準2D CAD。図面レンダリング表示 | 中 |
| `.hpgl` `.plt` `.hpg` | HP-GL / HP-GL/2 プロッタ | ペンプロッタ・カッティングプロッタのベクトルパス描画・ペン色切替 | 高 |
| `.amf` | Additive Manufacturing Format | 3Dプリント用 XML メッシュ (色・材質・複合構造対応) の3D表示 | 高 |
| `.bgcode` `.sl1` `.sl1s` `.ctb` `.cbddlp` `.pwmo` `.goo` | 光造形 (SLA/MSLA) スライスデータ | PrusaSlicer / Chitubox / Anycubic / Elegoo の層ごとの露光マスク画像スライダー表示 | 高 |
| `.tap` `.cnc` `.iso` (NC) `.apt` | NC加工データ / APT | フライス・旋盤ツールパスの3D表示・送り速度カラーリング | 高 |
| `.studio3` `.fcm` `.gsd` `.cwprj` | カッティングマシンデータ | Silhouette / Brother ScanNCut 等のカットラインプレビュー | 低 |

---

## 7. 電子回路・EDA・半導体・FPGA・組み込み・計測器

既対応の `kicad_*`/`sch`/`sym`/`lib`/`net`/`brd`/`lbr`/`gds`/`gds2`/`gdsii`/`vcd`/Gerber(zip) 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.gbr` `.gtl` `.gbl` `.gts` `.gbs` `.gto` `.gbo` `.gtp` `.gbp` `.gm1` `.gko` `.drl` `.xln` | Gerber / Excellon 単体ファイル | ZIP だけでなく単体のガーバー・ドリルファイルも直接レンダリング表示 | 高 |
| `.odb` `.tgz` (ODB++) `.ipc2581` `.cvg` | ODB++ / IPC-2581 | 次世代プリント基板製造データ。多層レイヤー・ネット・部品BOMの統合表示 | 中 |
| `.asc` (LTspice) `.asy` `.raw` (SPICE) `.cir` `.sp` `.spice` `.spi` | LTspice / ngspice / HSPICE | 回路図 (`.asc`) の描画、およびシミュレーション波形 (`.raw`) のボード線図・過渡解析グラフ | 高 |
| `.schdoc` `.pcbdoc` `.prjpcb` `.intlib` | Altium Designer | OLE2 構造の解析による回路図・PCBレイヤー・部品一覧表示 | 低 |
| `.dsn` (OrCAD/Specctra) `.max` (OrCAD) `.brd` (Allegro) | Cadence OrCAD / Allegro | 回路図・基板レイアウト・自動配線ルールの可視化 | 極低 |
| `.epro` `.eprj` `.json` (EasyEDA) | EasyEDA / 立創EDA | 回路図・PCBレイアウトの2D/3D表示 | 高 |
| `.fzz` `.fzp` `.fzpz` | Fritzing | ブレッドボード図・回路図・PCB図の3ビュー表示 | 高 |
| `.oas` `.oasis` | OASIS (半導体レイアウト) | GDSII 後継の IC マスクレイアウト標準。2D/3Dレイヤー表示 | 中 |
| `.lef` `.def` | LEF / DEF (ASIC 配置配線) | スタンダードセルライブラリとチップフロアプラン・配線レイヤー可視化 | 高 |
| `.liberty` `.lib` (Synopsys) `.sdf` (遅延) `.spef` | ASIC タイミング・寄生パラメータ | セル遅延ルックアップテーブル (2Dヒートマップ)・ピン容量・タイミング情報表示 | 高 |
| `.fst` `.ghw` `.lxt` `.lxt2` `.fsdb` `.wlf` | 高速デジタル波形ダンプ | GTKWave / GHDL / Verdi / ModelSim の波形 (Surfer / Wellen WASM 等で高速表示) | 中 |
| `.sr` (sigrok) `.sal` (Saleae Logic) `.logicdata` | ロジックアナライザ波形 | sigrok / Saleae のデジタル・アナログ混在波形とプロトコルデコード表示 | 高 |
| `.wfm` (Tektronix/Rigol) `.isf` `.trc` (LeCroy) `.bin` (Keysight) | オシロスコープ波形 | 計測器バイナリ波形データのグラフ表示・FFT・カーソル計測 | 中 |
| `.bit` `.bin` (FPGA) `.sof` `.pof` `.rbf` `.jed` `.svf` `.xsvf` | FPGA / CPLD ビットストリーム | Xilinx / Altera (Intel) / Lattice のヘッダ解析 (デバイス名・日時・サイズ) | 高 |
| `.ihex` `.srec` `.s19` `.s28` `.s37` `.mot` `.titxt` | 組み込みファームウェア HEX | Intel HEX / Motorola S-record のアドレスマップ・セグメント可視化・HEX/逆アセンブル | 高 |
| `.uf2` | USB Flashing Format (Microsoft) | RP2040 / Arduino 等マイコン用ファームウェア。ブロック一覧・ターゲットファミリID・アドレス表示 | 高 |
| `.svd` | CMSIS-SVD (ARM) | マイコンのペリフェラル・レジスタ・ビットフィールド構造のインタラクティブ図解 | 高 |
| `.dts` `.dtsi` `.dtb` | Linux Device Tree | デバイスツリーバイナリ (`.dtb`) のデコンパイルとハードウェア階層ツリー表示 | 高 |

---

## 8. 自動車・航空宇宙・ロボティクス・産業制御 (PLC/FA)

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.dbc` `.sym` (PEAK) `.arxml` | CAN バス定義 / AUTOSAR | 車載 CAN メッセージ・シグナルのビットレイアウト図 (8バイトマトリクス) とスケーリング一覧 | 高 |
| `.mf4` `.mdf` `.dat` (ASAM MDF) | ASAM MDF4 (車載計測ログ) | 自動車ECU開発の標準計測データ。多チャネル時系列グラフ・チャネルグループ検索 | 中 |
| `.blf` `.asc` (Vector CANoe) `.trc` (PCAN) `.log` (candump) | CAN / LIN / FlexRay バスログ | 時系列フレーム一覧・DBC適用デコード・シグナル波形グラフ | 高 |
| `.a2l` | ASAM MCD-2 MC (A2L) | ECU 適合・計測変数・マップ (特性曲線/曲面) 定義のツリー表示 | 高 |
| `.mcap` `.bag` `.db3` (ROS 2) | ROS / ROS 2 ロボットログ | Foxglove 互換のマルチモーダル再生 (トピック一覧・時系列・カメラ画像・LiDAR点群・TFツリー) | 中 |
| `.urdf` `.xacro` `.sdf` (Gazebo) `.mjcf` | ロボット記述モデル | ロボットのリンク・ジョイント構造3D表示と関節角度スライダー操作 | 高 |
| `.ulg` (PX4) `.bin` (ArduPilot DataFlash) `.tlog` (MAVLink) | ドローン フライトログ | 3D飛行軌跡マップ・姿勢角・バッテリー・振動・GPS・RC入力グラフ | 高 |
| `.l5x` `.l5k` `.acd` `.gxw` `.gx2` `.gx3` `.zap16` `.plcopen` | PLC プログラム (ラダー図) | 三菱電機 / キーエンス / Siemens / Rockwell / PLCopen XML のラダー回路図・STコード表示 | 中 |
| `.jbi` `.src` (KUKA) `.mod` (ABB) `.ls` (FANUC) | 産業用ロボット教示データ | ロボットの動作プログラム・教示点 (ティーチングポイント) の3D軌跡プレビュー | 中 |
| `.slx` `.mdl` (Simulink) | MATLAB / Simulink モデル | ブロック線図のインタラクティブ可視化・サブシステム階層展開 | 低 |
| `.fmu` | Functional Mock-up Unit (FMI) | 協調シミュレーションモデルのインターフェース (入出力変数・モデル構造XML) 表示 | 高 |
| `.mo` | Modelica | 物理モデリング言語のコンポーネント図・アイコン・方程式プレビュー | 中 |
| `.ccsds` `.xtce` | 宇宙機テレメトリ (CCSDS / XTCE) | 衛星パケット構造・テレメトリ項目定義のツリーとフレーム解析 | 中 |

---

## 9. 画像・RAW・ペイント・デザイン・DTP・ベクター

既対応の画像・RAW・`psd`/`psb`/`xcf`/`kra`/`ora`/`clip`/`sketch`/`xd`/`procreate`/`ai`/`eps` 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.pef` `.srw` `.rwl` `.3fr` `.fff` `.iiq` `.mrw` `.x3f` `.erf` `.kdc` `.dcr` `.mef` `.mos` `.nrw` `.sr2` `.srf` `.gpr` | 未対応カメラ RAW 形式 | Pentax / Samsung / Leica / Hasselblad / Phase One / Sigma / Minolta / GoPro 等の RAW 画像 | 中 |
| `.qoi` | Quite OK Image Format | 超高速可逆画像フォーマット。ブラウザ内 JS デコードで表示 | 高 |
| `.flif` `.bpg` `.wp2` | 次世代・実験的画像形式 | FLIF / BPG / WebP2 のデコード表示 | 中 |
| `.pcx` `.sgi` `.rgb` `.rgba` `.bw` `.ras` `.sun` `.pict` `.pct` `.iff` `.ilbm` `.lbm` | レトロ・ワークステーション画像 | PCX / SGI / Sun Raster / Mac PICT / Amiga IFF-ILBM (カラーサイクリング対応) | 高 |
| `.pi` `.mag` `.mki` `.q0` `.q4` `.pic` (X68000/PC-98) | 日本レトロPC画像形式 | PC-98 / X68000 / FM-TOWNS で流行した画像形式 (MAG / Pi / PIC 等) のブラウザ内デコード | 高 |
| `.farbfeld` `.ff` `.pfm` `.cin` `.dpx` | 映像・HDR・シンプル画像 | 映画フィルムスキャン DPX / Cineon、Portable FloatMap、suckless farbfeld | 高 |
| `.sai` `.sai2` | ペイントツール SAI / SAI2 | サムネイル・レイヤー構成の簡易抽出表示 | 極低 |
| `.mdp` | MediBang Paint / FireAlpaca | レイヤー画像・統合プレビュー表示 | 低 |
| `.afdesign` `.afphoto` `.afpub` | Affinity Designer / Photo / Publisher | 埋め込み高解像度プレビュー画像の抽出表示 | 中 |
| `.fig` | Figma ローカル保存ファイル | 埋め込みサムネイル・キャンバス構造メタデータ・ノードツリー表示 | 低 |
| `.cdr` `.cmx` | CorelDRAW | ZIP内サムネイル・ベクター簡易レンダリング | 低 |
| `.wmf` `.emf` `.emz` | Windows Metafile | Windows ベクター図形の Canvas/SVG 変換レンダリング | 高 |
| `.cgm` | Computer Graphics Metafile | 航空・防衛・技術文書向け国際標準2Dベクター図面表示 | 中 |
| `.fh8` `.fh9` `.fh10` `.fh11` `.xar` | FreeHand / Xara ベクター | レガシーDTPベクター形式のプレビュー | 極低 |
| `.ase` `.aseprite` | Aseprite ドット絵 | レイヤー・フレーム・タグ対応のドット絵アニメーション再生・スプライトシート表示 | 高 |
| `.pyxel` `.piskel` `.gal` (GraphicsGale) `.edge` | ドット絵エディタ形式 | PyxelEdit / Piskel / GraphicsGale / EDGE のアニメーション・パレットプレビュー | 高 |
| `.aco` `.ase` (Adobe Swatch) `.gpl` (GIMP Palette) `.pal` `.act` `.clr` | カラーパレット / スウォッチ | 色見本グリッド・HEX/RGB/CMYK/LAB 値一覧・コピー機能 | 高 |
| `.abr` `.gbr` `.gih` `.sut` (Clip Studio ブラシ) | ブラシファイル | Photoshop / GIMP / クリスタのブラシ先端画像・スタンプ一覧表示 | 中 |
| `.icc` `.icm` | ICC カラープロファイル | 色域 (CIE xy 色度図)・トーンカーブ・プロファイルメタデータ可視化 | 高 |
| `.indd` `.idml` `.qxd` `.qxp` `.sla` (Scribus) `.pub` (Publisher) | DTP・組版プロジェクト | IDML / Scribus (XML) のページレイアウト簡易表示、InDesign / Publisher のサムネイル抽出 | 中 |
| `.ps` `.prn` | PostScript | Ghostscript WASM / PS.js によるページレンダリング | 中 |
| `.jbig` `.jbg` `.jb2` `.fax` `.g3` `.g4` | FAX・白黒文書圧縮画像 | JBIG / JBIG2 / CCITT Group 3/4 のデコード表示 | 中 |
| `.mpo` `.jps` `.pns` | 3D ステレオ画像 | ニンテンドー3DS / 富士フイルム等の立体写真。アナグリフ・交差法・平行法・左右切替表示 | 高 |
| `.livp` `.mvimg` | Live Photos / Motion Photos | 静止画と埋め込みショート動画の切り替え再生 | 高 |

---

## 10. 動画・映像制作・放送・カラー・字幕

既対応の 63 動画拡張子および `srt`/`vtt`/`ass`/`ssa`/`lrc` 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.prproj` | Adobe Premiere Pro | gzip 展開された XML からシーケンス・タイムライン構造・使用素材一覧を可視化 | 高 |
| `.aep` `.aepx` | Adobe After Effects | コンポジション階層・レイヤー・エフェクト・使用フッテージ一覧表示 | 中 |
| `.drp` `.dra` | DaVinci Resolve | プロジェクト構造・タイムライン・クリップメタデータ表示 | 中 |
| `.fcpxml` `.fcpxmld` | Final Cut Pro XML | タイムラインのマルチトラック可視化・マーカー・クリップ一覧 | 高 |
| `.edl` (CMX 3600) `.ale` `.otio` `.otioz` | 編集リスト / OpenTimelineIO | 映像編集タイムラインの視覚的トラック表示・タイムコード一覧 | 高 |
| `.aup` (AviUtl) `.exo` | AviUtl プロジェクト / オブジェクト | タイムラインのレイヤー構造・テキスト・エフェクト一覧表示 | 中 |
| `.ymmp` | ゆっくりMovieMaker4 | JSONベースのタイムライン・字幕・立ち絵・音声アイテム一覧表示 | 高 |
| `.kdenlive` `.mlt` `.osp` `.vep` `.veg` | Kdenlive / MLT / OpenShot / Vegas | オープンソース/市販動画編集ソフトのタイムライン構造表示 | 高 |
| `.r3d` `.braw` `.ari` `.crm` | シネマカメラ RAW 動画 | RED / Blackmagic / ARRI / Canon Cinema RAW のメタデータ・タイムコード・プロキシ表示 | 極低 |
| `.scc` `.mcc` `.stl` (EBU) `.ttml` `.dfxp` `.smi` `.sbv` `.sup` (PGS) `.sub` `.idx` (VobSub) | 放送・Blu-ray・DVD 字幕 | テキスト字幕および画像ベース字幕 (`.sup` / VobSub) のタイムコード付きプレビュー | 高 |
| `.nk` | Foundry Nuke スクリプト | コンポジットノードグラフの可視化 | 高 |
| `.cdl` `.cc` `.ccc` | ASC CDL (カラー決定リスト) | Slope / Offset / Power / Saturation の数値とカラープレビュー | 高 |
| `.fla` `.xfl` `.dir` `.dcr` (Director) | Adobe Animate / Macromedia Director | XFL のタイムライン・ライブラリ素材一覧表示 | 低 |
| `.bink` `.bk2` `.ivf` `.mng` `.jng` | マイナー動画・アニメーション | MNG/JNG 複数フレーム画像、AV1/VP9 IVF コンテナ | 中 |

---

## 11. 音声・DAW・シンセサイザー・サンプラー

既対応の 56 音声拡張子以外の制作・業務用・シンセ系形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.als` `.alc` `.adg` | Ableton Live | gzip+XML を展開し、トラック・クリップ・MIDIノート・使用プラグイン一覧を表示 | 高 |
| `.flp` | FL Studio プロジェクト | バイナリ解析によるパターン・チャンネルラック・ピアノロール・ミキサー構成表示 | 中 |
| `.rpp` | REAPER プロジェクト | テキストベースのマルチトラックタイムライン・アイテム・FXチェーン・オートメーション表示 | 高 |
| `.dawproject` | Bitwig / Studio One Open DAWproject | オープン標準 DAW 交換形式。トラック・オーディオ/MIDI配置・オートメーションの完全可視化 | 高 |
| `.cpr` `.npr` `.logicx` `.ptx` `.ptf` `.song` (Studio One) `.cwp` (Cakewalk) `.aup3` (Audacity) | 主要商用 DAW プロジェクト | トラック構成・メタデータ・埋め込みプレビュー・SQLite (`.aup3`) 波形抽出 | 低 |
| `.sf2` `.sf3` `.sfz` `.dls` `.gig` `.nki` `.nkm` `.exs` | サンプラー / サウンドフォント | インストゥルメント一覧・キーゾーン/ベロシティマッピング図・仮想鍵盤での試奏 | 高 |
| `.fxp` `.fxb` `.vstpreset` `.aupreset` `.vital` `.serum` `.nmsv` `.h2p` | シンセ・エフェクト プリセット | パラメータ一覧・Vital (JSON) 等のウェーブテーブル・モジュレーション可視化 | 中 |
| `.rx2` `.rex` `.rcy` `.acid` | スライスループ音声 (REX2) | ビートスライス位置マーカー付き波形表示・試聴 | 低 |
| `.omf` `.aaf` | OMF / AAF (ポストプロダクション) | 映像・音響間のタイムライン交換形式。トラック配置・クリップ一覧表示 | 低 |
| `.adm` (Dolby Atmos BWF) `.amb` `.caf` (Spatial) | 立体音響・イマーシブオーディオ | 3D空間上のオブジェクト軌道・ベッド配置の可視化とバイノーラル試聴 | 中 |
| `.ir` `.sdir` `.ki` | インパルス応答 (IR) | 残響波形・周波数特性・ウォーターフォール (RT60) グラフ表示 | 高 |
| `.brstm` `.bfstm` `.bcstm` `.adx` `.hca` `.awb` `.acb` `.wem` `.bnk` (Wwise) `.fsb` | ゲーム音声・ミドルウェア | Nintendo / CRIWARE / Wwise / FMOD のループポイント付きゲームBGM再生 (vgmstream WASM) | 高 |
| `.sd2` `.nist` `.sph` `.ircam` `.paf` `.pvf` `.htk` `.avr` | 音声研究・放送用フォーマット | 音声認識コーパス (TIMIT/Sphere 等) の波形・スペクトログラム・音素ラベル表示 | 高 |
| `.TextGrid` (Praat) `.lab` `.eaf` (ELAN) | 音声学・韻律アノテーション | 音声波形・ピッチ曲線と同期した音素・単語・発話ティア表示 | 高 |

---

## 12. 楽譜・タブ譜・音楽ゲーム・チップチューン

既対応の `mid`/`musicxml`/`mxl`/`abc`/VOCALOID系/トラッカー27種/FM音源系/`osu`/`dwi` 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.gp` `.gp3` `.gp4` `.gp5` `.gpx` `.gp7` `.gp8` | Guitar Pro タブ譜 | `alphaTab` による五線譜＋ギタータブ譜レンダリングとシンセ再生 | 高 |
| `.ptb` `.tg` | Power Tab / TuxGuitar | ギタータブ譜レンダリングと再生 | 高 |
| `.mscz` `.mscx` | MuseScore 楽譜 | ZIP内 XML 解析または MusicXML 変換による五線譜表示・再生 | 高 |
| `.ly` | GNU LilyPond | テキスト楽譜のソース編集＋楽譜レンダリング | 中 |
| `.mei` | Music Encoding Initiative | 学術・デジタル人文学の標準楽譜 XML。Verovio WASM による高精度譜面描画 | 高 |
| `.krn` | Humdrum Kern | 音楽情報科学の記号楽譜形式。Verovio による五線譜表示 | 高 |
| `.sib` `.musx` `.dorico` `.ove` `.enc` | Sibelius / Finale / Dorico / Overture | 商用楽譜ソフトのメタデータ・埋め込みプレビュー抽出 | 極低 |
| `.chordpro` `.cho` `.crd` `.pro` | ChordPro (コード譜) | 歌詞の上部にギターコード・ダイアグラム付きで整形表示・移調機能 | 高 |
| `.bms` `.bme` `.bml` `.pms` `.bmson` | BMS / bmson (音ゲー譜面) | レーン別ノーツ配置図・BPM推移・密度グラフ・簡易再生 | 高 |
| `.sm` `.ssc` | StepMania 5 譜面 | 矢印譜面ビューア・BPM/ストップ表示・難易度別ノーツ統計 | 高 |
| `.tja` | 太鼓さん次郎 譜面 | ドン/カッ/連打のタイムライン譜面表示・分岐・BPM可視化 | 高 |
| `.sus` `.usc` | Sliding Universal Score (プロセカ系) | ロング・フリック・トレースノーツの縦スクロール譜面表示 | 高 |
| `.chart` `.mid` (Clone Hero / Guitar Hero) | ギターヒーロー譜面 | 5レーン譜面・スターパワー・セクション一覧表示 | 高 |
| `.sid` `.psid` `.rsid` | Commodore 64 SID 音楽 | WebSID / jsSID によるブラウザ内 SID チップエミュレーション再生 | 高 |
| `.psf` `.minipsf` `.psf2` `.usf` `.gsf` `.2sf` `.dsf` (Dreamcast) `.ssf` `.qsf` | 家庭用ゲーム機サウンド (PS1/PS2/N64/GBA/DS/SS/DC) | Portable Sound Format 系エミュレータ WASM による再生・曲情報表示 | 中 |
| `.ym` `.sndh` `.sc68` `.ahx` `.hvl` `.fc` `.fc14` `.cus` `.tfmx` `.mdat` | Atari ST / Amiga レトロ音楽 | YM2149 / Amiga チップチューン再生 | 高 |
| `.kar` `.cdg` | カラオケ (MIDI+歌詞 / CD+G) | 歌詞ハイライト同期再生・CD+G 低解像度グラフィック再生 | 高 |
| `.mub` `.pmd` (PC-98) `.rcp` `.r36` `.g36` | レコンポーザ / MUCOM88 コンパイル済 | 日本のレガシー MIDI シーケンサ (RCP) 等の再生・トラック表示 | 中 |
| `.mml` `.txt` (MML) | 汎用 MML (Music Macro Language) | MML テキストの構文ハイライトとブラウザ内シンセ再生 | 高 |

---

## 13. 文書・オフィス・電子書籍・ノート・組版・フォント

既対応の Office (Collabora)・`pdf`/`epub`/`mobi`/`azw`/`azw3`/`fb2`/`djvu`/`cbz`/`cbr`/`cb7`/`woff`/`woff2`/`otf`/`ttf`/`ttc`/`fon` 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.jtd` `.jtdc` `.jtt` | 一太郎 (ジャストシステム) | 日本の行政・法務で使われるワープロ文書。テキスト抽出・レイアウトプレビュー | 低 |
| `.hwp` `.hwpx` | Hancom Office (韓国標準ワープロ) | `.hwpx` (XML) / `.hwp` (OLE2) の文書レンダリング (`hwp.js` 等) | 高 |
| `.wps` `.wpt` `.et` `.dps` | WPS Office / Microsoft Works | レガシー/互換オフィス文書のプレビュー | 中 |
| `.abw` `.zabw` | AbiWord | XMLベースワープロ文書のHTMLレンダリング | 高 |
| `.xps` `.oxps` | OpenXPS (Microsoft 固定レイアウト) | ZIP内 FixedPage XML (XAML) のページレンダリング | 高 |
| `.dvi` `.xdv` | TeX Device Independent | TeX 出力のページ表示 | 中 |
| `.typ` | Typst | 次世代組版言語。Typst WASM によるリアルタイム PDF/SVG プレビュー | 高 |
| `.rst` `.rest` | reStructuredText | Python ドキュメント標準形式の HTML レンダリング | 高 |
| `.org` | Emacs Org-mode | 見出し折りたたみ・TODO・テーブル・数式・コードブロックのプレビュー | 高 |
| `.wiki` `.mediawiki` `.textile` `.creole` `.pod` `.man` `.1`–`.9` `.mdoc` | Wiki マークアップ / man ページ | MediaWiki / Textile / Unix man ページ (roff/troff) の整形表示 | 高 |
| `.texi` `.texinfo` `.docbook` `.dbk` | GNU Texinfo / DocBook XML | 技術マニュアルの構造化ドキュメントレンダリング | 高 |
| `.bib` `.ris` `.enw` `.nbib` `.csl` | 文献管理 (BibTeX / RIS / EndNote) | 論文リスト・引用スタイル (APA/IEEE等) プレビュー・検索フィルタ | 高 |
| `.one` `.onepkg` | Microsoft OneNote | セクション・ページ構造とテキスト/画像コンテンツ抽出表示 | 低 |
| `.enex` | Evernote エクスポート | 複数ノートの一覧・タグ・HTML本文・添付ファイル表示 | 高 |
| `.canvas` (Obsidian) | Obsidian Canvas | JSON Canvas 仕様のノード・エッジ無限キャンバスビューア | 高 |
| `.opml` | OPML (アウトライン / RSS一覧) | 折りたたみ可能なアウトラインツリー・フィード一覧表示 | 高 |
| `.chm` | Compiled HTML Help (Windows) | 目次ツリー・インデックス検索付きのヘルプドキュメント閲覧 | 高 |
| `.hlp` | Windows 3.1/95 WinHelp | レガシーヘルプファイルのテキスト・トピック閲覧 | 低 |
| `.lit` `.lrf` `.pdb` (PalmDoc/eReader) `.prc` `.pml` | レガシー電子書籍形式 | Microsoft Reader / Sony BBeB / PalmDOC の読書ビューア | 中 |
| `.cbt` `.cba` | コミックアーカイブ (TAR / ACE) | 既対応の `cbz`/`cbr`/`cb7` に加え TAR/ACE 版もコミックビューアで閲覧 | 高 |
| `.eot` `.pfb` `.pfa` `.afm` `.bdf` (フォント) `.pcf` `.fnt` `.ufo` `.glyphs` `.sfd` | 未対応フォント・フォント制作形式 | Type 1 / X11 ビットマップフォント / FontForge / Glyphs / UFO のグリフ一覧・ベジェ制御点表示 | 中 |

---

## 14. 図表・マインドマップ・ホワイトボード・UML

既対応の `drawio`/`excalidraw`/`mmd`/`puml`/`dot`/`gv` 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.d2` | D2 (Terrastruct) | モダンな宣言的ダイアグラム言語のレンダリング | 中 |
| `.pikchr` `.ditaa` `.aa` | Pikchr / Ditaa / ASCII Art 図 | テキスト図表の SVG レンダリング | 高 |
| `.bpmn` `.dmn` `.cmmn` | BPMN 2.0 / DMN (業務プロセス図) | `bpmn-js` / `dmn-js` による業務フロー図・デシジョンテーブル表示 | 高 |
| `.xmind` `.mm` (FreeMind/Freeplane) `.mmap` (MindManager) `.opml` `.smmx` | マインドマップ | ツリー/放射状マインドマップのインタラクティブ展開・ズーム表示 | 高 |
| `.graphml` `.gexf` `.gml` (Graph) `.pajek` `.net` (Pajek) `.gdf` (GUESS) | ネットワークグラフ解析 | Gephi / NetworkX 等の大規模ネットワーク図 (Sigma.js / Cytoscape.js) | 高 |
| `.cys` `.cyjs` | Cytoscape ネットワーク | バイオ・複雑ネットワークのスタイル付きグラフ表示 | 高 |
| `.yed` `.graphml` (yEd) | yEd ダイアグラム | 座標・ラベル・図形スタイル付きグラフ描画 | 高 |
| `.dia` | GNOME Dia | gzip+XML のフローチャート・UML図レンダリング | 高 |
| `.graffle` | OmniGraffle | plist/XML ベースの図面プレビュー | 低 |
| `.lucid` `.miro` `.rtb` `.tldr` | tldraw / Miro / Lucidchart | `.tldr` (JSON) は tldraw ビューアで完全表示、その他はボード構造プレビュー | 高〜低 |
| `.xmi` `.uml` `.mdj` (StarUML) `.asta` (Astah) `.eap` `.eapx` | UML モデリングツール | クラス図・シーケンス図・モデルツリーの可視化 | 中〜低 |
| `.wavedrom` `.wd` | WaveDrom | JSON記述のデジタルタイミングチャート SVG レンダリング | 高 |
| `.vega` `.vg.json` `.vl.json` | Vega / Vega-Lite | 宣言的データ可視化グラフのインタラクティブレンダリング | 高 |

---

## 15. データベース・データサイエンス・統計・BI

既対応の `sqlite`/`db`/`parquet`/`csv`/`jsonl`/`npy`/`npz`/`h5` (Netron) 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.duckdb` `.ddb` | DuckDB データベース | DuckDB-WASM によるテーブル一覧・スキーマ・SQL クエリ実行プレビュー | 高 |
| `.arrow` `.feather` `.ipc` `.arrows` | Apache Arrow / Feather | `apache-arrow` JS による高速テーブル・スキーマ・統計表示 | 高 |
| `.avro` `.orc` | Apache Avro / ORC | Hadoop / Spark 系シリアライズ・列指向データのスキーマとレコード表 | 高 |
| `.dbf` `.fpt` `.dbt` | dBase / FoxPro テーブル | レガシー業務データ・Shapefile 付属属性テーブルの表形式閲覧 | 高 |
| `.mdb` `.accdb` | Microsoft Access | テーブル一覧・レコード閲覧・クエリ/リレーション表示 (`mdb-reader` 等) | 高 |
| `.fdb` `.gdb` (Firebird) `.sdf` (SQL CE) `.realm` `.lmdb` `.leveldb` `.rocksdb` | 組込・モバイル DB | キーバリュー・テーブル構造のブラウザ内閲覧 | 低 |
| `.rdata` `.rds` `.rda` | R データファイル | R オブジェクト (データフレーム・リスト・ベクトル) のテーブル・要約統計表示 | 中 |
| `.sav` `.zsav` `.por` | IBM SPSS 統計データ | 変数ラベル・値ラベル付きの統計データテーブル・度数分布表示 | 高 |
| `.sas7bdat` `.xpt` | SAS 統計データ | 臨床試験・製薬業界標準 (CDISC XPT 等) のデータテーブル表示 | 高 |
| `.dta` | Stata 統計データ | 経済学・社会科学向けデータセットのラベル付きテーブル表示 | 高 |
| `.mat` (MATLAB) | MATLAB MAT-file (v4/v5/v7.3) | 変数ツリー・行列テーブル・1D/2D 配列プロット・画像表示 | 中 |
| `.zarr` | Zarr 多次元配列 | クラウド向けチャンク配列のメタデータ・スライス可視化 | 高 |
| `.pbix` `.pbit` | Power BI レポート | ZIP内データモデルスキーマ・ページ構成・DAX式一覧表示 | 低 |
| `.twb` `.twbx` | Tableau ワークブック | XML 解析によるデータソース・計算フィールド・ダッシュボード構成図 | 高 |
| `.qvd` `.qvf` | QlikView / Qlik Sense | テーブルスキーマ・データプレビュー | 低 |
| `.msgpack` `.cbor` `.bson` `.ubjson` `.ion` `.smile` `.flexbuffers` | バイナリ JSON 系シリアライズ | デコードして構造ツリー・JSON 表示 | 高 |
| `.pb` (汎用 Protobuf) `.binpb` | Protocol Buffers バイナリ | スキーマレスでのフィールド番号・型・値ツリー解析 (protoscope 風) | 高 |
| `.tsv` `.psv` `.ssv` `.fwf` | 区切りテキスト・固定長データ | タブ区切り・パイプ区切り・固定長カラムの自動検出テーブル表示 | 高 |

---

## 16. プログラミング・ビルド・デバッグ・プロファイリング・ログ

既対応の `traceevents`/`exe`/`dll`/`so`/`elf`/`wasm`/`diff`/`patch` 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.cpuprofile` `.heapprofile` `.heapsnapshot` | V8 / Chrome DevTools プロファイル | フレームグラフ (Flamegraph)・コールツリー・メモリ保持サイズツリー表示 | 高 |
| `.pb.gz` `.pprof` | Go / Google pprof | CPU/ヒーププロファイルのフレームグラフ・コールグラフ可視化 | 高 |
| `.perf.data` `.folded` `.speedscope.json` `.jfr` (Java Flight Recorder) `.etl` (Windows ETW) `.tracy` | システム・アプリプロファイラ | フレームグラフ・タイムライン・スレッド別実行トレース表示 | 中 |
| `.perfetto-trace` `.pftrace` | Perfetto トレース | Android / Linux / Chrome システムトレースのタイムライン可視化 | 中 |
| `.dmp` (Windows Minidump) `.core` `.mdmp` | クラッシュダンプ | 例外コード・レジスタ・スレッド一覧・スタックトレース・ロード済みモジュール一覧 | 中 |
| `.pdb` (Microsoft Debug Symbol) `.dsym` `.dwarf` `.map` | デバッグシンボル | 関数・型・ソース行マッピング検索 (※分子の `.pdb` とはヘッダで判別可能) | 中 |
| `.class` (Java) `.dex` `.odex` `.vdex` `.apk` `.aab` `.ipa` | JVM / Android / iOS バイナリ | クラス・メソッド逆コンパイル/バイトコード表示、APK/IPA のマニフェスト・権限・リソース一覧 | 中 |
| `.jar` `.war` `.ear` `.nupkg` `.whl` `.egg` `.gem` `.crate` `.vsix` `.crx` `.xpi` | 言語・拡張機能パッケージ | アーカイブ構造＋マニフェスト/メタデータ・依存関係一覧の専用ビュー | 高 |
| `.pyc` `.pyo` `.luac` `.beam` (Erlang) | バイトコードファイル | 逆アセンブル (オペコード・定数テーブル・関数一覧) 表示 | 高 |
| `.evtx` `.evt` | Windows イベントログ | 時刻・レベル・イベントID・プロバイダ別のフィルタ検索テーブル | 高 |
| `.journal` | systemd Journal バイナリログ | ユニット・優先度別のログ検索・タイムライン表示 | 中 |
| `.asl` `.logarchive` | macOS Unified Logging | サブシステム・カテゴリ別ログ閲覧 | 低 |
| `.lcov` `.info` `.gcov` `.gcda` `.gcno` `.cov` `.jacoco` | コードカバレッジレポート | ファイル別カバレッジ率バー・行ごとのヒット数ハイライト | 高 |
| `.junit` `.trx` `.tap` | テスト結果レポート | テストスイート合否サマリー・失敗スタックトレース・実行時間グラフ | 高 |
| `.sbom` `.spdx` `.cdx.json` | SBOM (ソフトウェア部品表) | 依存関係グラフ・ライセンス分布・コンポーネント検索表 | 高 |
| `.sourcemap` `.js.map` `.css.map` | Source Map | マッピング先ファイル一覧・サイズ内訳 (トレマップ可視化) | 高 |
| `.swagger` `.openapi` `.asyncapi` `.graphql` `.gql` `.proto` `.thrift` `.avsc` `.fbs` | API / IDL スキーマ | Swagger UI 風エンドポイント一覧・GraphQL スキーマ図・RPC 定義ツリー | 高 |
| `.tfstate` `.tfplan` | Terraform State / Plan | インフラリソース依存グラフ・変更差分 (作成/更新/削除) ビュー | 高 |

---

## 17. ネットワーク・セキュリティ・暗号・フォレンジック

既対応の `pcap`/`pcapng`/`cap`/`pem`/`crt`/`cer`/`der`/`csr`/`har` 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.saz` | Fiddler HTTP キャプチャ | ZIP内リクエスト/レスポンス一覧・ウォーターフォール・本文プレビュー | 高 |
| `.chls` `.chlsj` | Charles Proxy セッション | HTTP/HTTPS トラフィックツリー・ヘッダ・タイミング表示 | 高 |
| `.warc` `.warc.gz` `.arc` | Web ARChive (Internet Archive) | アーカイブ済みURL一覧・レスポンスHTMLのサンドボックス再現・メタデータ | 高 |
| `.pfx` `.p12` `.jks` `.keystore` `.bks` | 証明書ストア / PKCS#12 / Java KeyStore | パスワード入力 (任意) による証明書チェーン・エイリアス・有効期限確認 | 高 |
| `.crl` `.ocsp` `.p7b` `.p7c` `.p7s` `.p7m` | 失効リスト / PKCS#7 / CMS | 失効証明書一覧・署名者情報・署名検証ステータス表示 | 高 |
| `.gpg` `.pgp` `.asc` (PGP) `.kbx` | OpenPGP 鍵・署名・暗号文 | パケット構造解析 (鍵ID・ユーザーID・アルゴリズム・有効期限・署名一覧) | 高 |
| `.pub` (SSH) `.ppk` (PuTTY) `.known_hosts` | SSH 鍵・設定 | 鍵種別 (Ed25519/RSA等)・ビット長・フィンガープリント (SHA256/MD5)・ランダムアート表示 | 高 |
| `.jwt` | JSON Web Token | ヘッダ・ペイロードのデコード表示・有効期限カウントダウン | 高 |
| `.kdbx` `.kdb` `.1pux` | パスワードマネージャ (KeePass / 1Password) | マスターパスワード入力によるブラウザ内復号・エントリ検索 (読み取り専用) | 高 |
| `.ovpn` `.wg` (WireGuard) | VPN 設定ファイル | 接続先・暗号方式・ルート・埋め込み証明書の構造化表示 | 高 |
| `.lnk` (Windows ショートカット) `.desktop` `.webloc` | OS ショートカット / リンク | Windows LNK のターゲットパス・引数・タイムスタンプ・ボリューム情報解析 | 高 |
| `.pf` (Windows Prefetch) `.reg` `.hive` `NTUSER.DAT` `$MFT` `.usn` | Windows フォレンジック成果物 | 実行履歴・レジストリツリー・タイムライン解析ビュー | 中 |
| `.e01` `.ex01` `.aff` `.aff4` `.raw` (Forensic) | フォレンジックディスクイメージ | メタデータ (ケース番号・ハッシュ値)・パーティション構造表示 | 低 |
| `.yar` `.yara` `.sigma` `.stix` `.ioc` | 脅威インテリジェンス・検知ルール | ルール条件の構造化表示・MITRE ATT&CK マッピング可視化 | 高 |
| `.zone` `.db` (BIND DNS) | DNS ゾーンファイル | レコード種別 (A/AAAA/MX/TXT/CNAME 等) テーブルと TTL 一覧 | 高 |

---

## 18. 仮想化・コンテナ・ディスクイメージ・ファイルシステム・アーカイブ

既対応の `zip`/`tar`/`tgz`/`bz2`/`7z`/`rar`/`lzh`/`cab`/`ace`/`osz`/`gz`/`img`/`iso`/`vhd`/`vmdk`/`vdi`/`qcow2` 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.zst` `.tar.zst` `.tzst` `.xz` `.tar.xz` `.txz` `.lz4` `.lzma` `.br` `.snappy` `.lzo` `.Z` | モダン・Unix 系圧縮アーカイブ | 展開・中身ブラウズ (特に `.tar.zst` / `.tar.xz` は Linux で頻出) | 高 |
| `.cpio` `.ar` `.shar` `.pax` `.sit` `.sitx` `.hqx` `.sea` `.arc` `.zoo` `.arj` `.pak` | レガシー・特殊アーカイブ | Mac StuffIt / BinHex / Unix cpio・ar / DOS ARJ 等の中身一覧表示 | 中 |
| `.dmg` `.sparseimage` `.sparsebundle` | macOS ディスクイメージ | パーティション構成・ファイルツリー閲覧 | 低 |
| `.deb` `.rpm` `.pkg` `.msi` `.msix` `.appx` `.appimage` `.flatpak` `.snap` | OS インストーラ・パッケージ | パッケージ情報・依存関係・収録ファイル一覧・インストールスクリプト閲覧 | 中 |
| `.squashfs` `.sqsh` `.ext4` `.fat` `.fat32` `.ntfs` `.hfs` `.apfs` `.udf` `.cramfs` `.romfs` `.jffs2` | ファイルシステムイメージ | マウントせずにディレクトリ構造・ファイル一覧・メタデータをブラウズ | 中 |
| `.ova` `.ovf` `.vmx` `.vbox` `.vhdx` | 仮想マシンパッケージ・設定 | VM スペック (CPU/メモリ/NIC/ディスク構成) のサマリー表示 | 高 |
| `.oci` `.tar` (Docker Image) | コンテナイメージ Tarball | レイヤー一覧・履歴 (Dockerfile コマンド)・環境変数・サイズ内訳表示 | 高 |
| `.wim` `.esd` `.swm` | Windows Imaging Format | 収録エディション一覧・ファイルツリー閲覧 | 低 |
| `.d64` `.t64` `.adf` `.st` `.msa` `.d88` `.fdi` `.hdm` `.xdf` `.dim` `.dsk` `.atr` `.woz` | レトロPC フロッピー/テープイメージ | PC-98 (`fdi`/`hdm`/`d88`)・X68000 (`xdf`/`dim`)・MSX (`dsk`)・Apple II (`woz`)・Amiga (`adf`)・C64 (`d64`) のディレクトリ一覧とファイル抽出 | 高 |
| `.mdf` `.mds` `.nrg` `.cdi` `.ccd` `.sub` `.chd` | 光ディスクイメージ | Alcohol 120% / Nero / DiscJuggler / MAME CHD のトラック構成・TOC 表示 | 中 |
| `.pst` `.ost` `.olm` | Outlook / Mac Mail アーカイブ | フォルダ階層・メール一覧・検索・添付ファイル表示 | 中 |
| `.tnef` `winmail.dat` | Microsoft TNEF | Outlook 添付 `winmail.dat` の中身 (本文・埋め込みファイル) 展開表示 | 高 |

---

## 19. ゲーム開発・ゲームアセット・MOD・セーブデータ・エミュレータ

既対応の Unity YAML (`unity`/`prefab`/`asset` 等) や EmulatorJS 対応 ROM (`nes`/`sfc`/`gb`/`gba`/`n64`/`gen`/`sms`/`gg`/`ws`/`ngp`/`pbp`) 以外の形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.uasset` `.umap` `.pak` (Unreal) `.uproject` `.uplugin` | Unreal Engine アセット | アセット依存関係・プロパティツリー・テクスチャ/メッシュ抽出・`.uproject` 構成表示 | 低 |
| `.tscn` `.tres` `.godot` `.pck` `.scn` | Godot Engine | シーンツリー・ノードプロパティ・リソース構造・PCK パッケージ一覧表示 | 高 |
| `.unitypackage` `.assets` `.bundle` `.ab` | Unity パッケージ / AssetBundle | 収録アセット一覧・プレビュー画像・依存関係表示 | 中 |
| `.tmx` `.tsx` (Tiled) `.ldtk` | 2D タイルマップエディタ | Tiled / LDtk のマップ全体レンダリング・レイヤー切替・オブジェクト配置表示 | 高 |
| `.wad` `.pk3` `.bsp` `.vpk` `.vtf` `.vmt` `.mdl` (Source) | Doom / Quake / Source Engine | WAD/BSP マップ2D/3Dプレビュー、VTF テクスチャ表示、VPK アーカイブ閲覧 | 高 |
| `.nbt` `.mca` `.mcr` `.schem` `.schematic` `.litematic` `.mcworld` `.mcpack` `.mcaddon` | Minecraft データ・建築設計図 | NBT タグツリー、チャンクマップ2D俯瞰、Schematic/Litematic の3Dブロック建築ビューア | 高 |
| `.rpgmvp` `.rvdata2` `.rxdata` `.lmu` `.ldb` `.lmt` | RPGツクール (MV/MZ/VXAce/2000) | マップ・データベース・イベントコマンド一覧・暗号化画像プレビュー | 中 |
| `.xp3` `.ks` `.tjs` `.rpa` `.rpy` `.nsa` `.sar` | ノベルゲーム (吉里吉里 / Ren'Py / NScripter) | スクリプトの会話フロー表示・アーカイブ内立ち絵/CG一覧 | 中 |
| `.nds` `.3ds` `.cia` `.nsp` `.xci` `.gcm` `.wbfs` `.rvz` `.cso` `.chd` `.pce` `.col` `.a26` `.a78` `.lnx` `.jag` `.vb` `.vec` `.rom` (MSX) | 未対応ゲーム機 ROM / ディスク | ヘッダ解析 (タイトル・リージョン・アイコン画像・容量)、一部は軽量エミュレータ起動 | 中 |
| `.ips` `.bps` `.ups` `.xdelta` `.vcdiff` `.ppf` | ROM パッチファイル | パッチ適用アドレス範囲・ハッシュ (CRC32/SHA1)・変更サイズサマリー表示 | 高 |
| `.sav` `.srm` `.mcr` `.gci` `.ps2` `.vmp` `.sram` | ゲーム機セーブデータ | メモリーカード (PS1/GC/PS2等) のブロック一覧・ゲームアイコン・セーブ名表示 | 中 |
| `.fm2` `.bk2` `.smv` `.vbm` `.m64` `.lmp` (Doom) `.dem` (Source/Quake) | TAS / ゲームリプレイ | 入力キー履歴 (コントローラ入力タイムライン)・フレーム数・再追記回数表示 | 高 |
| `.p8` `.p8.png` `.tic` | PICO-8 / TIC-80 ファンタジーコンソール | カートリッジのラベル・コード・スプライトシート・マップ・BGMプレビュー (または実行) | 高 |
| `.chr` `.nam` `.pal` | レトロゲーム グラフィックタイル | ファミコン/ゲームボーイ等の 2bpp/4bpp タイルシート・パレット切替表示 | 高 |

---

## 20. 趣味・ボードゲーム・クラフト・手芸・鉄道・天文・その他特化形式

ニッチだが特定コミュニティで非常に需要が高い・面白い専用形式。

| 拡張子 | 形式名 / ソフト | 概要・プレビュー内容 | 実現性 |
| --- | --- | --- | --- |
| `.pes` `.dst` `.jef` `.exp` `.vp3` `.hus` `.xxx` `.pec` `.vip` `.sew` `.shv` `.csd` | 刺繍ミシンデータ | Brother / Tajima / Janome / Bernina 等の刺繍ステッチ描画・色替え順・針数・縫い順シミュレーション再生 | 高 |
| `.pat` (Seamly2D/Valentina) `.val` `.vit` `.dxf` (AAMA/ASTM) | 洋裁・アパレル型紙 (パターン) | 縫い代・ノッチ・布目線付きの型紙2D図面と寸法表表示 | 高 |
| `.knt` `.knit` `.oxs` `.xsd` (Pattern Maker) `.pat` (PCStitch) | 編み物・クロスステッチ図案 | グリッドチャート・記号凡例・DMC/Olympus 刺繍糸番号一覧表示 | 高 |
| `.pdo` | ペパクラデザイナー (Pepakura) | 3Dモデルと展開図 (切り取り線・山折り/谷折り線・のりしろ) の連動プレビュー | 低 |
| `.ldr` `.mpd` `.dat` (LDraw) `.io` (BrickLink Studio) `.lxf` | LEGO ブロック 3Dモデル | LDraw パーツライブラリによる3Dブロック表示・組み立てステップ送り | 高 |
| `.pgn` `.fen` `.epd` | チェス棋譜・局面 | 盤面再生・手番送り・評価値グラフ・コメント表示 | 高 |
| `.sgf` `.ngf` `.gib` `.ugf` | 囲碁棋譜 (Smart Game Format) | 碁盤の着手再生・変化図ツリー・死活/コメント表示 | 高 |
| `.kif` `.ki2` `.csa` `.jkf` `.sfen` `.usi` | 将棋棋譜・局面 | 将棋盤の指し手再生・持ち駒表示・変化手順・消費時間グラフ | 高 |
| `.mjlog` `.tenhou` `.mjson` | 麻雀牌譜 (天鳳 / 雀魂 等) | 卓上牌姿・捨て牌・鳴き・点数推移の局別リプレイ再生 | 高 |
| `.ged` `.gedcom` `.gedx` | GEDCOM (家系図標準) | インタラクティブな家系図ツリー・人物プロフィール・年表表示 | 高 |
| `.oud` `.oud2` | OuDia / OuDiaSecond (鉄道ダイヤ) | 日本の鉄道ファン定番ソフト。時刻表テーブルと列車ダイヤグラム (スジ図) の描画 | 高 |
| `.xtc` `.scarm` `.any` `.tra` | 鉄道模型レイアウト設計 | XTrackCAD / SCARM / AnyRail の線路配置2D/3D図・使用レール部品表 | 中 |
| `.cook` `.mx2` `.mmf` `.recipe` | 料理レシピ (Cooklang / Meal-Master) | 材料リスト (人数スケーリング対応)・調理手順・タイマー付き表示 | 高 |
| `.ofx` `.qfx` `.qif` `.mt940` `.camt` `.gnucash` `.beancount` `.ledger` `.hledger` | 会計・家計簿・銀行明細 | 収支明細テーブル・勘定科目ツリー・月別キャッシュフローグラフ表示 | 高 |
| `.cal` `.vnt` `.vcs` `.ldif` | レガシー予定表・メモ・ディレクトリ | vCalendar / vNote / LDAP LDIF の構造化カード・テーブル表示 | 高 |
| `.cp` `.fold` `.origami` | 折り紙展開図 (FOLD / Crease Pattern) | 山折り・谷折り線の色分け描画と3D折り畳みアニメーション表示 | 高 |
| `.puz` `.ipuz` `.jpz` | クロスワードパズル | パズル盤面・タテ/ヨコのカギ一覧・ブラウザ内で解けるインタラクティブ表示 | 高 |
| `.anki2` `.apkg` `.colpkg` | Anki 単語帳デッキ | カード一覧・表面/裏面プレビュー・メディア/タグ・学習統計表示 | 高 |
| `.fountain` `.fdx` (Final Draft) `.celtx` | 脚本・シナリオ (映画・ドラマ) | 柱・ト書き・セリフの標準脚本フォーマット整形表示・登場人物別セリフ集計 | 高 |
| `.tw` `.twee` | Twine インタラクティブフィクション | パッセージ間の分岐ノードグラフ表示とテストプレイ | 高 |
| `.sky` `.cat` (Stellarium / Cartes du Ciel) | 天文観測リスト・星図 | 天体リスト・等級/星座フィルタ・簡易星図プロット | 高 |
| `.sc` `.sd` | スプレッドシート (Unix sc / sc-im) | テキストベース表計算のセル計算結果テーブル表示 | 高 |

---

## 優先度・実装アプローチの参考メモ

実装コストとインパクトのバランスから、次のような軸で選定すると進めやすい。

1. **JS/WASM ライブラリが成熟していて即効性が高いもの**
   - BIM: `.ifc` (`web-ifc`)
   - 3D / CAD: `.3dm` (`rhino3dm`), `.splat` (3DGS), `.scad` (OpenSCAD WASM), `.bvh`
   - データベース: `.duckdb` (DuckDB-WASM), `.arrow` / `.feather` (`apache-arrow`), `.dbf`, `.mdb`
   - 楽譜・タブ譜: `.gp` / `.gp5` / `.gpx` (`alphaTab`), `.mei` (`verovio`)
   - 業務図・グラフ: `.bpmn` (`bpmn-js`), `.graphml` / `.gexf` (`cytoscape` / `sigma`), `.vl.json` (`vega-lite`)
   - プロファイル: `.cpuprofile` / `.pprof` (Flamegraph), `.lottie` / `.riv`
   - 地理空間: `.pmtiles` / `.mbtiles` (`maplibre-gl`), `.fgb` (`flatgeobuf`), `.gpkg`, `.geotiff`
   - ボードゲーム・趣味: `.pgn` (チェス), `.sgf` (囲碁), `.kif` (将棋), `.ged` (家系図), `.pes`/`.dst` (刺繍), `.oud`/`.oud2` (鉄道ダイヤ)
2. **既存の科学・医療ビューア群 (`edf`, `nii`, `fits`, `vcd`, `pdb`, `fasta`) の自然な拡張**
   - 脳波・神経科学: `.vhdr`/`.vmrk`/`.eeg` (BrainVision), `.gdf`, `.xdf`, `.ab1` (Sanger), `.hea`/`.atr` (WFDB 心電図)
   - バイオ・化学: `.nwk` (系統樹), `.fcs` (フローサイトメトリー), `.jdx` (分光スペクトル), `.bed`/`.gff3`/`.vcf.gz`
   - 物理・解析: `.vtu`/`.vtp` (`vtk.js`), `.root` (`jsroot`), `.mseed`/`.segy` (地震波形)
   - 電子・組み込み: 単体 `.gbr`/`.drl`, `.asc`/`.raw` (LTspice), `.fst` (高速デジタル波形), `.dbc` (CAN), `.uf2`, `.ihex`/`.srec`
3. **アーカイブ・コンテナ系の取りこぼし解消**
   - `.tar.zst` / `.tar.xz` / `.zst` / `.xz`
   - `.apk` / `.ipa` / `.deb` / `.rpm` / `.jar` / `.whl`
   - レトロPCディスクイメージ (`.d88`, `.fdi`, `.hdm`, `.adf`, `.d64`)
