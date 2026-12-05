# 未対応形式の一覧の、実現性が中・低・極低の 147 行の仕分け (2026-12-05)

`preview-format-candidates-remaining-2026-12-05.md` の R3 のための調べ。元の一覧は `preview-format-candidates.md` (docs/ 直下)。
ここには事実と見立てだけを書く。どの順で何をするかは plan の `preview-format-candidates-r3-2026-12-05.md`。

## 数 (12-05 の時点、`FILE_KIND_EXTENSIONS` との照合)

| | 一覧の拡張子 (重複なし) | 専用のビューアあり | 汎用の経路だけ | 無し |
| --- | --- | --- | --- | --- |
| 全体 | 1246 | 581 | 17 | 648 |
| 実現性「高」 | 729 | 558 | 9 | 162 |
| 中・低・極低 | 517 | 23 | 8 | 486 |

中・低・極低の「専用あり」23 は、ほぼ全部が**別の形式が拡張子を持っている**もの (下の「重なり」)。数え方は kind の表への所属で、
テキストの判定でエディタに落ちるもの (`.proto` など) は「無し」に数えている。

## 仕分けの記号

- **A** 依存なしで自前のパーサが書ける (仕様が公開・逆解析の文書がある・テキスト/XML/JSON・zip や OLE の中が読める形式)。
- **C** 中身は独自で描けないが、**埋め込みのサムネイル・メタデータ・中の木**がある (OLE の SummaryInformation・zip の中の thumbnail・XMP の
  Thumbnails・ヘッダの PNG)。「中の絵 + 情報」を正直に出す (描けたふりはしない)。
- **B** 新しい依存 (JS/WASM) が要る。R1 と同じ扱い (ライセンス・本番の CSP・別のチャンク)。共通の依存: **h5wasm** (HDF5、下の 9 行が使う)・
  **geotiff** (タイルの TIFF)・**fzstd** (zstd の復号)。
- **S** サーバーが要る (フォルダの形式・大きなディスクイメージ・ffmpeg で変換・LibreOffice/Collabora で開く・カメラ RAW の派生)。
- **X** 実現できない見立て (仕様が非公開で手掛かりもない・暗号化・描くのに本体のエンジンが要る・ライセンスが合わない)。行うかどうかは利用者が決める。

## 拡張子の重なり (sniff が要る)

先頭 64 KiB で分ける。違えば今までの経路に落とす (`planPreviewBody`)。

| 拡張子 | 今の持ち主 | 一覧の形式 | 見分け |
| --- | --- | --- | --- |
| `.nex` | 系統樹 (NEXUS) | NeuroExplorer | `NEX1`/`NEX5` の印 |
| `.scn` | ゲームの記録 | Leica の WSI | TIFF/BigTIFF の頭 |
| `.img` | 仮想ディスク | 眼科 OCT | 印が無い → 行わない (X) |
| `.trc` | 車載 | OpenSim・LeCroy | `PathFileType` / `WAVEDESC` |
| `.sto` | MSA (Stockholm) | OpenSim | `# STOCKHOLM` でない・`endheader` |
| `.raw` | 音声・回路 | Thermo・フォレンジック | 行わない (X、印が無い・独自) |
| `.nc` | G-code | Amber・NetCDF | `CDF\x01`/`\x02`・HDF5 の印 (G-code 側の sniff は既にある) |
| `.out` | バイナリ | Gaussian/ORCA の出力 | テキストで `Gaussian`/`O   R   C   A` |
| `.dat` | テキスト・バイナリ | Fluent・MDF4 | `MDF     ` (Fluent の .dat は X) |
| `.rst` | 文書のマークアップ | ANSYS の結果 | バイナリ (NUL を含む) |
| `.bdf` | EDF (BioSemi) | Nastran・BDF フォント | `STARTFONT` / Nastran のカード (`GRID`・`CQUAD4` …) |
| `.las` | 検層 (LAS テキスト) | LiDAR | `LASF` |
| `.mid` | MIDI | MapInfo の属性 | `MThd` でないテキスト |
| `.qml` | テキスト・Qt UI | QGIS のスタイル | `<!DOCTYPE qgis` / `<qgis` |
| `.xml` | テキスト・MusicXML | LandXML | 根の要素 `LandXML` |
| `.abc` | ABC 譜 | Alembic | `Ogawa` の印 |
| `.asm` | テキスト | NX/Creo | 行わない (X) |
| `.sfc` | ROM (SNES) | SXF | テキストの SXF/`ISO-10303-21` |
| `.tgz` | アーカイブ | ODB++ | アーカイブの一覧のまま (中の `matrix/matrix` を見て ODB++ を出すのは中の行で) |
| `.brd` | EAGLE | Allegro | 行わない (X)。EAGLE のまま |
| `.bin` | ROM・バイナリ | Keysight | `AG01`/`AG10` の印 |
| `.mod` | トラッカー | ABB RAPID | テキストで `MODULE` (トラッカーはバイナリ、既にバイナリだけ取る sniff がある) |
| `.mdl` | Vensim・ソースの資産 | Simulink | `Model {` / `Library {` |
| `.gbr` | ガーバー | GIMP のブラシ | 20 バイト目からの `GIMP` |
| `.bk2` | ゲームの記録 (BizHawk) | Bink 2 | `KB2` |
| `.caf` | 音声 | 空間音響の CAF | 音声のまま (チャンネルの配置を情報に出すだけ) |
| `.dsf` | 音声 (DSD) | Dreamcast の PSF | `PSF` の印 |
| `.pmd` | MMD のモデル | PMD (PC-98 の音楽) | MMD は `Pmd` の印 |
| `.pdb` | 分子 | PalmDoc・MSVC のシンボル | 60 バイト目の型 (`TEXtREAd`/`BOOKMOBI`)・`Microsoft C/C++ MSF` |
| `.sdf` | 分子・回路・ロボット | SQL CE | 行わない (X) |
| `.mat` | テキスト・Unity | MATLAB | `MATLAB 5.0 MAT-file` / v4 の頭 |
| `.dmp` | FM 音源 | ミニダンプ | `MDMP` |
| `.class` | バイナリ | Java | `CAFEBABE` |
| `.sub` | 字幕 | CloneCD の副チャンネル | 行わない (X、印が無い) |
| `.3ds` | 3D (3DS Max) | ニンテンドー 3DS | `NCSD` (0x100) |
| `.vb` | テキスト (VB) | バーチャルボーイ | バイナリ |
| `.sav` | 表 (SPSS) | ゲームのセーブ | `$FL2` でない → 16 進 (セーブは中身の印が無い) |

一覧の中どうしの重なり: `.dcr` (Kodak RAW と Director)・`.ptx` (Leica 点群と Pro Tools)・`.xtc` (GROMACS と XTrackCAD)・`.pak`
(Quake と Unreal)・`.mdf` (MDF4 と光ディスク)・`.odb` (ODB++ と Abaqus)・`.gdb` (Esri と Firebird)・`.dsn` (Specctra と OrCAD)・
`.max` (3ds Max と OrCAD)。

## 行ごとの見立て

| 節 | 拡張子 | 形式 | 記号 | 見立て |
| --- | --- | --- | --- | --- |
| 1 | `.set` `.fdt` | EEGLAB | A+B | `.set` は MAT v5 (自前) か v7.3 (HDF5)。`.fdt` は float32 の生 |
| 1 | `.fif` | FIFF | A | タグの木。波形と計測点 |
| 1 | `.cnt` | Neuroscan / ANT | A | Neuroscan は 900 バイトの頭 + int16。ANT は RIFF で RAW3 の圧縮 |
| 1 | `.mff` | EGI MFF | S | フォルダの形式 (zip にしたものだけ A) |
| 1 | `.nwb` | NWB | B | HDF5 |
| 1 | `.abf` | Axon ABF1/2 | A | pyABF の文書 |
| 1 | `.smr` `.smrx` | Spike2 | A | SON32 は文書あり。SON64 (smrx) は neo の読み手が手掛かり |
| 1 | `.acq` | AcqKnowledge | A | bioread の文書 |
| 1 | `.plx` `.pl2` `.nex` `.nex5` | Plexon / NeuroExplorer | A / X | plx・nex・nex5 は公開の頭。pl2 は非公開 (X) |
| 1 | `.snirf` `.nirs` | fNIRS | B / A | snirf は HDF5、nirs は MAT |
| 1 | `.scp` | SCP-ECG | A | 節の木とハフマン |
| 1 | `.mfer` | MFER | A | タグ形式、仕様公開 |
| 1 | `.mgz` `.mgh` | FreeSurfer の体積 | A | 頭 + 体積 (mgz は gzip)。NIfTI のビューアへ |
| 1 | `.annot` `.curv` `.pial` `.inflated` | FreeSurfer の面 | A | 三角形の面の印 `FF FF FE`。3D へ |
| 1 | `.svs` `.ndpi` `.scn` `.mrxs` `.vms` `.bif` | WSI | B / S | TIFF のタイルを範囲読みで (geotiff)。サムネイルとラベルの IFD がある。mrxs・vms は複数ファイル (S) |
| 1 | `.czi` `.lif` `.nd2` `.oib` `.oif` `.lsm` `.ims` | 顕微鏡 | A / B / S | czi・lif・nd2 は A (無圧縮)、oib は OLE (A)、lsm は TIFF (B)、ims は HDF5 (B)、oif は複数ファイル (S) |
| 1 | `.e2e` `.fda` `.fds` `.img` | 眼科 OCT | A / X | OCT-Converter が手掛かり。`.img` は印が無い (X) |
| 1 | `.trc` `.mot` `.sto` `.osim` | OpenSim | A | テキストと XML。モーションのビューアへ |
| 2 | `.sam` `.bam` `.cram` `.bai` | SAM/BAM | A / B | sam・bam (BGZF、fflate)・bai は A。cram は rANS ほかで重い (B) |
| 2 | `.mzml` `.mzxml` `.mgf` `.raw` `.d` | 質量分析 | A / X / S | XML と base64 の配列は A。Thermo の raw は X、Agilent の .d はフォルダ (S) |
| 2 | `.fid` `.1r` `.2rr` `.nmr` `.mnova` | NMR | A / S / X | 単体は点列 (A)、ppm 軸は隣の acqus/procs (S)。mnova は X |
| 2 | `.dcd` `.xtc` `.trr` `.nc` `.lammpstrj` | MD の軌跡 | A | xtc は圧縮の移植 (約 300 行)。nc は NetCDF-3 |
| 2 | `.fchk` `.wfn` `.wfx` `.molden` `.out` | 量子化学 | A | テキスト。構造・エネルギー・振動 |
| 2 | `.h5ad` `.loom` | 単一細胞 | B | HDF5 |
| 2 | `.dna` `.xdna` `.sbd` | プラスミド | A | SnapGene は Biopython の文書。環状の地図 |
| 2 | `.pod5` `.fast5` | Nanopore | B | pod5 は Arrow + zstd、fast5 は HDF5 |
| 3 | `.nc` `.nc4` `.cdf` | NetCDF | A / B | NetCDF-3 は A、NetCDF-4 は HDF5 (B)。`.cdf` は NASA CDF と別形式 |
| 3 | `.grib` `.grib2` `.grb` `.grb2` | GRIB | A | 単純パッキング・PNG・JPEG2000 (既存の codec-openjpeg) |
| 3 | `.bufr` | BUFR | A | 節と記述子の一覧まで。値の復号は WMO の表 (数 MB) が要る |
| 3 | `.win` `.win32` | WIN 地震波形 | A | 仕様公開 |
| 3 | `.cgns` `.cas` `.dat` `.foam` `.ensight` | CFD | B / A / X / S | cgns は HDF5、cas はメッシュ (A)、dat は X、foam・ensight はフォルダ (S) |
| 3 | `.odb` `.rst` `.op2` `.unv` `.inp` `.bdf` | FEA | X / A | Abaqus の odb は X。rst・op2 は逆解析の文書 (A、重い)、unv・inp・bdf はテキスト (A) |
| 3 | `.xisf` | XISF | A | XML の頭 + ブロック。FITS と同じ見せ方 |
| 4 | `.osm` `.osm.pbf` `.o5m` | OSM | A | pbf は protobuf + zlib (自前で小さく)。地図へ |
| 4 | `.las` `.laz` `.copc.laz` `.e57` `.pts` `.ptx` | 点群 | A / B | las・e57・pts・ptx は A、laz は laz-perf (B) |
| 4 | `.tab` `.mif` `.mid` | MapInfo | A | mif/mid はテキスト。tab の本体は隣の .map/.dat (情報だけ) |
| 4 | `.gdb` `.lyr` `.lyrx` `.aprx` `.mxd` | ArcGIS | S / X / A / C | gdb はフォルダ、lyr は X、lyrx は JSON、aprx は zip の JSON、mxd は OLE のサムネイル |
| 4 | `.qgz` `.qgs` `.qml` `.qlr` | QGIS | A | XML。レイヤの木 |
| 4 | `.s57` `.000` `.s101` `.bsb` `.kap` | 電子海図 | A | ISO 8211 (形の点と線まで)。kap は RLE のラスタ |
| 4 | `.landxml` `.xml` | LandXML | A | 面と線形 |
| 5 | `.blend` | Blender | C+A | 頭のサムネイル (TEST ブロック)・SDNA でオブジェクトの一覧 |
| 5 | `.usd` `.usda` `.usdc` | OpenUSD | A / X | usda はテキスト (prim の木と形)。usdc は crate + LZ4 で重い |
| 5 | `.abc` | Alembic | A | Ogawa の木 (オブジェクトの一覧) まで。形は重い |
| 5 | `.ma` `.mb` | Maya | A / C | ma は MEL のテキスト (ノードの木)。mb は IFF の木 |
| 5 | `.max` | 3ds Max | C | OLE のサムネイル |
| 5 | `.c4d` | Cinema 4D | X | 手掛かりなし |
| 5 | `.hip` `.hiplc` `.hipnc` `.bgeo` `.bgeo.sc` | Houdini | A / B | hip は cpio 風のテキスト (ノード)。bgeo は JSON/バイナリ JSON。sc は blosc |
| 5 | `.ztl` `.zpr` | ZBrush | X | 非公開 |
| 5 | `.lwo` `.lws` | LightWave | A | three の LWOLoader (three は依存にある) |
| 5 | `.vdb` | OpenVDB | X | 木の読み手が大きい。JS の実装なし |
| 5 | `.mtlx` | MaterialX | A | XML のノードの図 (three の MaterialXLoader もある) |
| 5 | `.sbs` `.sbsar` | Substance | A / X | sbs は XML のノードの図。sbsar は独自 |
| 5 | `.live2d` `.moc` `.moc3` `.model3.json` `.motion3.json` | Live2D | A / X | JSON は A (テクスチャ・モーションの曲線)。moc は Cubism Core (独自のライセンス) が要る (X) |
| 6 | `.dwg` | DWG | C / B | 頭のサムネイル (BMP/PNG) と版。描くには LibreDWG (GPL) |
| 6 | `.sat` `.sab` | ACIS | A | エンティティの一覧まで。形は X |
| 6 | `.x_t` `.x_b` | Parasolid | X | カーネルが要る |
| 6 | `.sldprt` `.sldasm` `.slddrw` | SOLIDWORKS | C | 埋め込みのプレビュー |
| 6 | `.ipt` `.iam` `.idw` | Inventor | C | OLE のサムネイル |
| 6 | `.catpart` `.catproduct` `.prt` `.asm` | CATIA / NX / Creo | X | 非公開 |
| 6 | `.f3d` `.f3z` | Fusion 360 | C | zip の中のサムネイル |
| 6 | `.skp` | SketchUp | C | 埋め込みの PNG |
| 6 | `.rvt` `.rfa` `.nwd` `.nwc` | Revit / Navisworks | C / X | rvt・rfa は OLE の `RevitPreview4.0`。Navisworks は X |
| 6 | `.jww` `.jwc` | Jw_cad | A | 形式が公開。2D の線と文字 |
| 6 | `.sfc` `.p21` | SXF | A | 2D の図形 (STEP の Part 21 のテキスト) |
| 6 | `.studio3` `.fcm` `.gsd` `.cwprj` | カッティング | A / X | fcm は逆解析の文書 (A)、他は X |
| 7 | `.odb` `.tgz` `.ipc2581` `.cvg` | ODB++ / IPC-2581 | A | IPC-2581 は XML。ODB++ は tgz の中の features |
| 7 | `.schdoc` `.pcbdoc` `.prjpcb` `.intlib` | Altium | A | OLE の中のレコード (python-altium が手掛かり)。prjpcb は INI |
| 7 | `.dsn` `.max` `.brd` | OrCAD / Allegro | A / X | Specctra の dsn は S 式 (A)。OrCAD・Allegro は X |
| 7 | `.oas` `.oasis` | OASIS | A | 公開仕様。GDS のビューアへ |
| 7 | `.fst` `.ghw` `.lxt` `.lxt2` `.fsdb` `.wlf` | 波形ダンプ | A / X | fst・ghw・lxt は A (LZ4・fastlz は小さく自前)。fsdb・wlf は X |
| 7 | `.wfm` `.isf` `.trc` `.bin` | オシロ | A | 各社の公開の頭 |
| 8 | `.mf4` `.mdf` `.dat` | ASAM MDF | A | ブロックの木、zip 圧縮のデータは fflate |
| 8 | `.mcap` `.bag` `.db3` | ROS | A / B / S | bag は A、mcap は zstd のチャンクで fzstd (B)、db3 は SQLite (サーバーの表) |
| 8 | `.l5x` `.l5k` `.acd` `.gxw` `.gx2` `.gx3` `.zap16` `.plcopen` | PLC | A / X | l5x・l5k・plcopen は A (ラダーを描ける)。他は X |
| 8 | `.jbi` `.src` `.mod` `.ls` | ロボット教示 | A | テキスト。ロボットのビューアへ |
| 8 | `.slx` `.mdl` | Simulink | A | slx は zip の XML (ブロックの位置がある)。mdl はテキスト |
| 8 | `.mo` | Modelica | A | テキスト。gettext の `.mo` と sniff で分ける |
| 8 | `.ccsds` `.xtce` | 宇宙機テレメトリ | A | XTCE は XML、CCSDS は頭の一覧 |
| 9 | `.pef` `.srw` … `.gpr` | カメラ RAW | S | 画像の派生はサーバー (`media_types.rs`) |
| 9 | `.flif` `.bpg` `.wp2` | 実験的な画像 | B / X | flif・bpg は JS の復号器 (B)。wp2 は復号器なし (X) |
| 9 | `.sai` `.sai2` | SAI | X | 暗号化 |
| 9 | `.mdp` | MediBang | A | 逆解析の文書 (層は zlib) |
| 9 | `.afdesign` `.afphoto` `.afpub` | Affinity | C | 埋め込みのサムネイル |
| 9 | `.fig` | Figma | C | zip の thumbnail.png |
| 9 | `.cdr` `.cmx` | CorelDRAW | C | X4 以降は zip のサムネイル |
| 9 | `.cgm` | CGM | A | メタファイルのビューアへ |
| 9 | `.fh8` … `.xar` | FreeHand / Xara | X | xar は仕様が公開だが大きい |
| 9 | `.abr` `.gbr` `.gih` `.sut` | ブラシ | A / S | abr・gbr・gih は A、sut は SQLite |
| 9 | `.indd` `.idml` `.qxd` `.qxp` `.sla` `.pub` | DTP | C / A / X | indd は XMP のサムネイル、idml・sla は A、QuarkXPress は X、pub は OLE (C) |
| 9 | `.ps` `.prn` | PostScript | S | Ghostscript (AGPL) で描く。EPS の今の経路を見て決める |
| 9 | `.jbig` `.jbg` `.jb2` `.fax` `.g3` `.g4` | FAX | A | JBIG1・CCITT は自前、JBIG2 は重い |
| 10 | `.aep` `.aepx` | After Effects | A | RIFX の木・XML |
| 10 | `.drp` `.dra` | DaVinci | A / S | drp は zip の中、dra はフォルダ |
| 10 | `.aup` `.exo` | AviUtl | A | タイムラインのビューアへ |
| 10 | `.r3d` `.braw` `.ari` `.crm` | シネマ RAW | X / A | ari は無圧縮の 12 ビット (A)。他は X |
| 10 | `.fla` `.xfl` `.dir` `.dcr` | Animate / Director | C / A | fla は zip の XFL。dir は RIFX の木 |
| 10 | `.bink` `.bk2` `.ivf` `.mng` `.jng` | マイナー動画 | S / A | bink は ffmpeg (S)、ivf は WebCodecs、mng・jng は自前 |
| 11 | `.flp` | FL Studio | A | PyFLP の文書 |
| 11 | `.cpr` … `.aup3` | 商用 DAW | A / S / X | song は zip の XML (A)、aup3 は SQLite (S)、ptx は逆解析 (A、重い)、他は X |
| 11 | `.fxp` … `.h2p` | プリセット | A / X | fxp・fxb・vstpreset・aupreset・vital・h2p は A。serum・nmsv は X |
| 11 | `.rx2` `.rex` `.rcy` `.acid` | REX | X / A | REX は独自の codec (X)。acid は WAV のチャンク |
| 11 | `.omf` `.aaf` | OMF / AAF | A | AAF は OLE (トラックの木)。OMF は重い |
| 11 | `.adm` `.amb` `.caf` | 立体音響 | A | WAV + axml の XML |
| 12 | `.ly` | LilyPond | S | 描くには LilyPond 本体 |
| 12 | `.sib` … `.enc` | 商用楽譜 | X | 非公開 |
| 12 | `.psf` … `.qsf` | ゲーム機の音 | A / B | タグは A。鳴らすにはエミュレータの WASM (GPL が多い) |
| 12 | `.mub` `.pmd` `.rcp` `.r36` `.g36` | PC-98 の音楽 | A | rcp は MIDI に変換して既存の再生へ。mub・pmd は FM のビューアの対応次第 |
| 13 | `.jtd` `.jtdc` `.jtt` | 一太郎 | A | OLE の本文の流れ (逆解析) |
| 13 | `.wps` `.wpt` `.et` `.dps` | WPS / Works | S | LibreOffice (Collabora) が開ける |
| 13 | `.dvi` `.xdv` | DVI | A | 字の位置 (フォントは近似) |
| 13 | `.one` `.onepkg` | OneNote | A | MS-ONESTORE は公開 (重い)。onepkg は CAB |
| 13 | `.hlp` | WinHelp | A | helpdeco の文書 |
| 13 | `.lit` `.lrf` `.pdb` `.prc` `.pml` | 旧電子書籍 | A | prc は MOBI (foliate-js)。lit は重い |
| 13 | `.eot` … `.sfd` | フォント | A / S | ufo はフォルダ (S)。他は A (Type1 は字形を自前で描く) |
| 14 | `.d2` | D2 | B | Go の WASM |
| 14 | `.graffle` | OmniGraffle | C | パッケージの Preview |
| 14 | `.lucid` `.miro` `.rtb` `.tldr` | ホワイトボード | A / X | tldr は JSON (A)、他は X |
| 14 | `.xmi` `.uml` `.mdj` `.asta` `.eap` `.eapx` | UML | A / X / B | xmi・uml・mdj は A、asta は X、eap は Access (B) |
| 15 | `.fdb` … `.rocksdb` | 組み込み DB | A / S / X | lmdb は A、leveldb・rocksdb はフォルダ (S)、他は X |
| 15 | `.rdata` `.rds` `.rda` | R | A | XDR (xz は復号器が要る) |
| 15 | `.mat` | MATLAB | A / B | v4・v5 は A、v7.3 は HDF5 |
| 15 | `.pbix` `.pbit` | Power BI | A | Report/Layout の JSON (頁の配置)。データは X |
| 15 | `.qvd` `.qvf` | Qlik | A / X | qvd は A |
| 16 | `.perf.data` … `.tracy` | プロファイラ | A / X | folded・speedscope・perf・jfr は A、etl・tracy は X |
| 16 | `.perfetto-trace` `.pftrace` | Perfetto | A | protobuf の TracePacket |
| 16 | `.dmp` `.core` `.mdmp` | ダンプ | A | ミニダンプ・ELF core |
| 16 | `.pdb` `.dsym` `.dwarf` `.map` | シンボル | A / S | MSF は A、dsym はフォルダ |
| 16 | `.class` `.dex` `.odex` `.vdex` `.apk` `.aab` `.ipa` | JVM / Android | A | 定数プール・AXML・アイコン |
| 16 | `.journal` | systemd | A | 公開の形式 |
| 16 | `.asl` `.logarchive` | macOS のログ | A / S | logarchive はフォルダ |
| 17 | `.pf` `.reg` `.hive` `NTUSER.DAT` `$MFT` `.usn` | Windows の成果物 | A | Prefetch の圧縮 (Xpress Huffman) は自前 |
| 17 | `.e01` `.ex01` `.aff` `.aff4` `.raw` | ディスクイメージ | A / X | E01 は頭と区画まで。他は X |
| 18 | `.cpio` … `.pak` | 古いアーカイブ | A / S | 一覧はサーバーの `archive.rs` に足す (R2 と同じ道) |
| 18 | `.dmg` `.sparseimage` `.sparsebundle` | macOS | S | |
| 18 | `.deb` … `.snap` | パッケージ | A / S | deb・rpm・pkg・msi・msix は一覧と頭。appimage・snap は squashfs |
| 18 | `.squashfs` … `.jffs2` | FS イメージ | S | |
| 18 | `.wim` `.esd` `.swm` | WIM | S | |
| 18 | `.mdf` … `.chd` | 光ディスク | A / S | ISO 9660 の一覧は A。chd は S |
| 18 | `.pst` `.ost` `.olm` | Outlook | A | MS-PST は公開 (重い)。olm は zip の XML |
| 19 | `.uasset` `.umap` `.pak` `.uproject` `.uplugin` | Unreal | C / A | uasset は頭のサムネイルと名前の表。JSON は A |
| 19 | `.unitypackage` `.assets` `.bundle` `.ab` | Unity | A | unitypackage は tar.gz の中の preview.png。UnityFS は一覧まで |
| 19 | `.rpgmvp` … `.lmt` | RPG ツクール | A | rpgmvp は PNG の頭で鍵が分かる。Marshal・LCF |
| 19 | `.xp3` … `.sar` | ノベルゲーム | A | 暗号化された xp3 は X |
| 19 | `.nds` … `.rom` | ゲーム機 ROM | A / X | EmulatorJS にコアがあるものは既存の ROM の道へ。無いものは頭の情報 (題名・バナー) |
| 19 | `.sav` … `.sram` | セーブ | A | メモリーカード (mcr・gci・vmp・ps2) はアイコンと題名 |
| 20 | `.pdo` | ペパクラ | A | 逆解析の文書 (3D と展開図) |
| 20 | `.xtc` `.scarm` `.any` `.tra` | 鉄道模型 | A / X | XTrackCAD はテキスト (A)、他は X |
