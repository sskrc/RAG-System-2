# フロントエンドのファイルプレビュー

フロントエンド (Web UI) はファイルエクスプローラ上で 100 種類を超えるファイル形式をブラウザ内でプレビューできます。
このドキュメントでは、プレビューできるファイル形式と、各ビューアに付属する機能を説明します。


## ビューアの選ばれかた

ファイルを開くと、拡張子とメタデータに基づいて次の優先順位でビューアが選択されます
(実装: `apps/frontend-web/src/components/FileExplorer/FullPreviewOverlay.tsx`、ビューア登録は `Viewers/Registry.tsx`)。

1. 一般的な画像・動画 → インラインメディアページ (ズーム可能画像 / 動画プレイヤー + メディア情報シート)
2. 専用ビューアのレジストリ (PSD、3D、DICOM、EPUB など形式ごとの専用ビューア)
3. アーカイブ (zip 内が Gerber なら基板ビューア、ROM ならエミュレータ)
4. ROM ファイル → ブラウザ内エミュレータ
5. テキストファイル → コードエディタ (Monaco)
6. バイナリファイル → HEX ダンプ + 逆アセンブラ
7. フォールバック (内容からテキスト/バイナリを自動判定)

5 と 7 の判定に読むのは先頭 64 KiB だけ (Range)。先頭がバイナリなら、拡張子がテキストでも HEX ダンプにする。
テキストは 8 MiB まで読み、超えたら先頭 8 MiB を読み取り専用で出す (実装: `FileExplorer/utils/previewText.ts`)。

サイドバーにも縮小版のプレビューが表示され、多くのビューアがコンパクトモードで再利用されます。

---

## 画像

対応拡張子:
`png` `jpg` `jpeg` `jfif` `gif` `apng` `webp` `avif` `bmp` `svg` `ico` `cur` `icns` `tif` `tiff` `heic` `heif` `jxr` `jxl` `jp2` `j2k` `j2c` `jpc` `exr` `hdr` `dds` `tga` `ktx` `ktx2` `pam` `pbm` `pgm` `pnm` `ppm` `xbm` `xpm` `psd` `psb` `xcf` `eps`
および RAW 形式: `arw` (Sony) `cr2` `cr3` (Canon) `dng` `nef` (Nikon) `orf` (Olympus) `raf` (Fuji) `rw2` (Panasonic)

![画像プレビューと EXIF 表示](./assets/EXIF.gif)

- ホイール / ピンチで最大 16 倍までズーム、ドラッグでパン
- スクロールで **メディア情報シート** を表示 — EXIF (カメラのメーカー・機種、ISO、F 値)、GPS 位置情報 (緯度経度・高度)、解像度、**顔タグ** (写真 AI が検出した人物)
- **OCR 領域選択** — 画像を長押しすると OCR 済みの段落・表・図の領域が表示され、タップでテキストをコピーできます
- システムは低解像度のプレビュー (WebP サムネイル・派生プレビュー) を自動生成し、まず低解像度版を表示してからメニューでオリジナルを読み込めます。ブラウザが直接表示できない RAW 形式などもサーバー生成サムネイルで表示されます

### 専用画像ビューア

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| Photoshop | `psd` `psb` | クライアント側でレイヤー合成。**レイヤーツリー** の表示/非表示切替 (クリッピングレイヤー対応)、PNG としてダウンロード |
| GIMP | `xcf` | レイヤーツリー付き合成表示 |
| ゲームテクスチャ | `dds` `tga` | クライアントデコード表示 |
| Netpbm / X11 | `pbm` `pgm` `ppm` `pnm` `xbm` `xpm` | クライアントデコード表示 |
| ペイント / デザイン | `kra` (Krita) `ora` (OpenRaster) `clip` (Clip Studio) `sketch` `xd` `procreate` | ファイルに埋め込まれた**統合プレビュー画像**を抽出して表示、PNG ダウンロード |
| iWork | `pages` `numbers` `key` | 埋め込みプレビュー (画像 / QuickLook PDF) を抽出して表示 |
| Illustrator | `ai` | PDF 互換データをブラウザの PDF ビューアで表示 |

![psd 表示](./assets/psd.png)

---

## 動画

ブラウザ再生対応: `mp4` `webm` `ogg` `ogv` `mov` `mkv` `m4v` (ブラウザのコーデック対応をランタイム判定)
それ以外にも `avi` `flv` `ts` `wmv` `264` `265` など 60 以上の動画拡張子を認識し、非対応形式にはダウンロード / 形式変換を案内します。

- フルスクリーン再生、ポスター画像表示
- **文字起こしパネル** (後述) をトグル表示
- 低解像度の派生プレビュー動画を優先再生し、メニューからオリジナルに切替可能


---

## 音声

ブラウザ再生対応: `mp3` `wav` `ogg` `m4a` `flac` `aac` + 音声のみの `webm`
それ以外にも `aiff` `ape` `dsf` `opus` `wma` など約 60 の音声拡張子を認識します。

![音声プレイヤー](./assets/Audio.png)

- スペクトラム / オシロスコープ / アートワークを切り替えられるビジュアライザ
- 音量・ミュート、サイドバー用のコンパクト表示

![イコライザ](./assets/EQ.png)

- **17 バンドグラフィックイコライザ** (25 Hz〜24 kHz)。再生中の音声にリアルタイムで適用できます


- **文字起こしパネル** — AI インデックス (whisper.cpp) が生成した文字起こしをセグメント単位で表示。時刻をクリックするとその位置にシークし、再生位置に合わせて自動でハイライトが追従します。音声・動画共通で、共有リンク経由でも利用できます

---

## 音楽制作系

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| MIDI | `mid` `midi` | サウンドフォント (WebAudioFont) による再生、トラック別カラーの**ピアノロール表示**、トラックごとのミュート/ソロ、軽量再生モード |
| 楽譜 (MusicXML) | `xml` `musicxml` `mxl` | OpenSheetMusicDisplay による**五線譜レンダリング** + ソース表示タブ。MIDI プレイヤーと再生位置を連携 |
| ボーカロイド / UTAU | `vsqx` `vpr` `vsq` `ust` `ustx` `ccs` `svp` `s5p` `dv` `ppsf` `tssln` `ufdata` | プロジェクトを共通形式 (UfData) に変換し、**WORLD (WebAssembly) + UTAU 音源でブラウザ内歌声合成**して再生。ピアノロールと歌詞を表示し、ノート単位の合成進捗を表示 |
| トラッカー / チップチューン | `mod` `xm` `s3m` `it` `mptm` `mtm` `med` `okt` `669` `umx` など約 25 形式 | **libopenmpt (WebAssembly)** によるブラウザ内再生。シーク、Order/Pattern/Row 表示、ソングメッセージ表示 |
| プレイリスト | `m3u` `m3u8` `pls` `cue` | トラック一覧表示。同フォルダの音声ファイルを自動解決して**その場で連続再生** (CUE はトラック位置へシーク) |

Utaformatix 変換モーダルから、上記のボーカロイド系形式と MIDI / MusicXML の相互変換 (歌詞変換・音素マッピングプリセット付き) もできます。

![Midi再生](./assets/midi.png)

---

## Office 文書・PDF

対応拡張子:
`doc` `docx` `docm` `dotx` `dotm` `xls` `xlsx` `xlsm` `xltx` `xltm` `xlsb` `ppt` `pptx` `pptm` `potx` `potm` `ppsx` `odt` `ods` `odp` `odf` `odg` `ott` `ots` `otp` `rtf` `csv` `pdf`

**Collabora Online (WOPI)** により、表示だけでなく**そのままブラウザで編集**できます。共有リンク経由では読み取り専用になります。

![オフィス](./assets/xlsx.png)

---

## テキスト・コード

`txt` `md` `rs` `py` `js` `ts` `tsx` `json` `yml` `toml` `sh` `css` `html` `go` `rb` `c` `cpp` `sql` `xml` `log` `php` `ps1` `kt` `cs` `java` `tex` `diff` `patch` など約 90 の拡張子に対応。

- **Monaco Editor** (VS Code と同じエディタ) による構文ハイライト付きの表示・**編集**
- **リアルタイム共同編集** — Yjs (CRDT) + WebSocket により、複数人で同じファイルを同時編集できます。接続中のピア数を表示
- 「編集 / プレビュー / 分割」の表示モード切替 (分割比はドラッグで変更可能)

プレビュータブは拡張子ごとに専用表示になります:

| 形式 | プレビュー内容 |
| --- | --- |
| Markdown (`md` など) | レンダリング表示 (Mermaid 図・KaTeX 数式対応) |
| HTML / MHTML | iframe でそのまま実行 |
| TSX / JSX | **Sucrase でその場でコンパイルして React コンポーネントをライブ実行** |
| CSV | テーブル表示 |
| JSON / JSON5 / YAML / TOML / INI / XML | 折りたたみ可能な構造ツリー |
| LaTeX (`tex`) | 数式レンダリング |
| `diff` `patch` | 色付き差分表示 |
| Jupyter (`ipynb`) | セル + 実行結果 (outputs) の表示 |
| JSON Lines (`jsonl` `ndjson`) | レコードをテーブル表示 (列は自動検出) |
| Graphviz (`dot` `gv`) | **Graphviz (WebAssembly)** でグラフをレンダリング |
| AsciiDoc (`adoc` `asciidoc`) | asciidoctor.js によるレンダリング表示 |
| 字幕 / 歌詞 (`srt` `vtt` `ass` `ssa` `lrc`) | タイムコード付きのキュー一覧表示 (話者名対応) |
| Unity (`unity` `prefab` `asset` など) | Unity YAML の構造ツリー / シェーダーグラフ表示 |
| osu! 譜面 (`osu`) / StepMania (`dwi`) | 曲情報・難易度などのメタデータ表示 |
| UI 定義 (`qml` `xib` `storyboard` など) | UI 構造ツリー |

![Midi再生](./assets/MD.png)

---

## バイナリ・データベース

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| バイナリ | `bin` `exe` `so` `dll` `elf` `o` `class` など + 内容から自動判定 | 仮想スクロール対応の **HEX ダンプ** + **Capstone による逆アセンブラ** タブ |
| SQLite | `db` `sqlite` `sqlite3` | テーブル一覧と内容をテーブル表示 (サーバー API 経由) |
| MLモデル | `onnx` `tflite` `safetensors` `gguf` `pt` `pth` `h5` `pb` など約 60 パターン | ローカル同梱の **Netron** でモデルのグラフ構造を可視化 |
| Parquet | `parquet` | hyparquet によるテーブル表示 (100 行ごとのページング) |
| 証明書 | `pem` `crt` `cer` `der` `csr` | X.509 証明書 / CSR のフィールド表示 (サブジェクト、発行者、有効期間、SAN、期限切れ警告)。マルチブロック PEM 対応 |
| メール | `eml` `mbox` | ヘッダ・本文 (HTML はサンドボックス表示)・**添付ファイルのダウンロード**。mbox はメッセージ一覧から選択 |
| カレンダー | `ics` | 予定一覧 (日時・場所・主催者・繰り返し) |
| 連絡先 | `vcf` `vcard` | 連絡先カード表示 (電話・メール・住所リンク) |

![Netron](./assets/NETRON.png)

---

## 3D・CAD・エンジニアリング

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| 3D モデル | `glb` `gltf` `obj` `fbx` `stl` `ply` `3ds` `3mf` `usdz` `x3d` `dae` | Three.js による表示。回転/ズーム (OrbitControls)、自動回転、グリッド、同フォルダのテクスチャ自動解決 |
| CAD (STEP) | `stp` `step` | **OpenCASCADE (WebAssembly)** でメッシュ化して 3D 表示 |
| CAD (DXF) | `dxf` | 2D 図面ビューア (LINE / POLYLINE / 円弧 / 楕円 / ブロック参照など)。パン・ズーム、レイヤー色対応 |
| MagicaVoxel | `vox` | ボクセルモデルを **3D 表示** (パレット色・複数モデル対応、自動回転) |
| MMD | `pmx` `pmd` (+ `vmd` モーション、`vpd` ポーズ) | MMD モデル表示、**VMD モーション再生・音声同期・物理演算トグル** |
| G-code | `gcode` `gc` `nc` `ngc` | 3D プリンタのツールパスを**レイヤー別に 3D 表示** (レイヤースライダー付き) |
| Gerber | 基板データの zip | **PCB のレイヤー合成表示**、レイヤーごとの表示切替 |
| DICOM | `dcm` | 医用画像ビューア (dwv) — ウィンドウ調整などのツール付き |

![3D再生](./assets/3D.png)

---

## 科学・工学の専門形式

どれもブラウザ内で完結する (バックエンド処理なし)。拡張子が他の形式と重なるものは中身を見て判別し、違えばその旨を表示します。

| 分野 | 形式 | 拡張子 | 機能 |
| --- | --- | --- | --- |
| デジタル回路 | VCD (Value Change Dump) | `vcd` | iverilog / Verilator / GHDL などの波形。スコープ別の信号ツリー、バスの値表示 (16 / 2 / 10 進・符号付き)、x / z の色分け、時間軸ズーム・パン、カーソル位置の値一覧 |
| 化学・構造生物 | PDB / mmCIF / 小分子 CIF / SDF / MOL / MOL2 / PQR / GRO | `pdb` `ent` `cif` `mmcif` `sdf` `mol` `mol2` `pqr` `gro` | 分子を **3D 表示** (球棒 / 空間充填 / スティック / 線)。元素・鎖・残基・B 因子の色分け、結合の自動推定、モデル / SDF レコード切替と SDF の属性、原子クリックで情報、結晶は単位格子を表示 |
| 生命情報 | FASTA / FASTQ / GenBank | `fasta` `fa` `fna` `faa` `ffn` `frn` `fas` `fastq` `fq` `gb` `gbk` `genbank` | レコード一覧と統計 (N50 / GC / 組成 / 長さ分布)、塩基着色の配列表示、相補鎖・6 フレーム翻訳、IUPAC モチーフ検索、FASTQ の位置別品質、GenBank の特徴マップと表 |
| 天文 | FITS | `fits` `fts` | 画像 (zscale / パーセンタイル切り、linear / log / sqrt / asinh / 平坦化、カラーマップ、キューブの面送り)、TAN の WCS で赤経・赤緯を表示、ヘッダ表、BINTABLE / TABLE |
| 脳画像 | NIfTI-1 / NIfTI-2 | `nii` `nii.gz` | 軸位・冠状・矢状の **3 断面**を連動カーソルで表示。sform / qform から向きを合わせ、窓調整・カラーマップ・4D の時間送り・ヘッダ情報 |
| RF・高周波 | Touchstone | `s1p` 〜 `s8p` (`s5p` を除く) `snp` | \|S\| dB・位相・群遅延・安定係数のグラフ、**スミスチャート** (Z = R + jX / VSWR の読み取り)、表 |
| ネットワーク | pcap / pcapng | `pcap` `pcapng` `cap` | Wireshark 風のパケット一覧 (表示フィルタ・プロトコル色)、プロトコルツリーと HEX の相互ハイライト、プロトコル階層・会話の統計 |
| 生体信号 | EDF / EDF+ / BDF | `edf` `bdf` | EEG / ECG / PSG の多チャネル波形。時間窓・振幅倍率・自動スケール、表示フィルタ (HPF / LPF / ノッチ)、EDF+ の注釈、ヘッダ表 |

`.xyz` (点群として 3D ビューアへ)、`.fit` (Garmin FIT)、`.s5p` (Synthesizer V) は既存の形式が優先されます。`.gb` は中身で判別し、GenBank のテキストなら配列ビューア、Game Boy の ROM ならこれまでどおりエミュレータで開きます。

---

## アーカイブ・エミュレータ

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| アーカイブ | `zip` `tar` `tar.gz` `tgz` `tar.bz2` `7z` `rar` `lzh` `lha` `cab` `ace` `osz` など | 展開せずに**中身をフォルダ階層でブラウズ**。個別ファイルの取り出しも可能 |
| コミック | `cbz` `cbr` `cb7` | **ページ送りコミックビューア**。見開き表示、右→左/左→右の読み方向切替、サムネイル一覧、ページの先読み |
| Flash | `swf` | **Ruffle (WebAssembly)** によるブラウザ内再生 |
| ゲーム ROM | `nes` `sfc` `gb` `gbc` `gba` `n64` `z64` `gen` `sms` `gg` `ws` `ngp` など | **EmulatorJS によるブラウザ内実行**。ゲームパッド対応。zip はアーケード (MAME) として起動可能 |
| ディスクイメージ | `img` `iso` `vhd` `vmdk` `vdi` `qcow2` | **v86 (x86 エミュレータ) で OS をブラウザ内起動** (ISO は CD-ROM として、フロッピーイメージは FDA として)。起動できるのは raw だけ。先頭を見て、可変長 VHD・VMDK・VDI・qcow は起動せずに形式名と `qemu-img convert -O raw` を出す |

---

## その他の特殊形式

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| 電子書籍 | `epub` | 目次 (nav / NCX) 付きの読書ビュー、章送り |
| GPS / 地図 | `gpx` `kml` `kmz` `geojson` `topojson` `shp` `fit` | 地図上にトラック・ルート・ウェイポイント・ポリゴンを描画。Shapefile は GeoJSON に変換、Garmin FIT はアクティビティのトラックを表示 |
| Torrent | `torrent` | WebTorrent によるブラウザ内ダウンロード/シード、進捗・速度表示 |
| Scratch | `sb` `sb2` `sb3` | TurboWarp 埋め込みでプロジェクトを実行 |
| draw.io | `drawio` | diagrams.net 埋め込みで表示・**編集・保存** |
| フォント | `woff` `woff2` `otf` `ttf` `ttc` `fon` | 英数字・記号・ひらがなのサンプルをサイズ別 (12〜48px) に表示 |
| ショートカット | `url` | リンク先の表示と外部オープン |

![GPX表示](./assets/GPX.png)

---

## プレビューに付属する共通機能

- **サムネイル / 低解像度プレビュー** — サーバーが WebP サムネイルと派生プレビュー (画像: WebP、動画: WebM/MP4) を自動生成。一覧・プレビューはまず軽量版を表示し、必要に応じてオリジナルを読み込みます
- **AI 要約** — サイドバーにファイルの AI 生成要約を表示
- **AI チャット** — プレビュー画面からそのままファイルについて AI に質問できます
- **共有** — ファイル/フォルダごとに共有リンクを発行 (パスワード・有効期限・書き込み可否・フォトギャラリーモード)。共有ページでも同じプレビューが動作します → 詳細は [sharing.md](sharing.md)
- **画像アップスケール** — `jpg` `png` `webp` `heic` などを Real-ESRGAN で高解像度化 (モデル選択可)
- **メディア変換** — ffmpeg による動画/音声の形式変換 (複数ファイルの一括変換対応)
- **Web 公開** — `html` `htm` `tsx` とディレクトリを Web ページとして公開
- **ダウンロード** — 全ビューアのヘッダーからダウンロード可能。共有側では選択ファイルの ZIP 一括ダウンロードに対応
- **ナビゲーション** — 矢印キー / モバイルのスワイプで前後のファイルへ移動。未保存の編集がある場合は確認モーダルを表示
