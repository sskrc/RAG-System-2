# フロントエンドのファイルプレビュー

フロントエンド (Web UI) は、ファイルエクスプローラで開いたファイルを、100 種類を超える形式についてブラウザの中でプレビューします。

拡張子だけではどのビューアで開くかが決まらないファイルもあります (`.ts` は TypeScript のソースにも MPEG-TS の動画にも使われる)。ビューアは次の節の優先順位で選び、拡張子が複数の形式に重なるものはファイルの中身を見て決めます。

いくつかのビューアは、このシステムの外のホストに接続します。**draw.io は図の XML 全体を外のホストから読み込んだエディタに渡し、PlantUML は図のソースを外の描画サーバーに送ります**。地図は表示する場所のタイルを配信元に要求し、MIDI は音色のプリセット名だけを要求します (ファイルの内容は送らない)。この 4 つは管理画面の「外部サービス」で止められます (既定ではすべて有効)。Torrent のダウンロードとシードは、この設定とは別に、トラッカーと他のピアに接続します。HTML のプレビューは、文書が `https:` のアドレスで名指すスクリプト・スタイル・フォント・画像 (CDN のライブラリなど) を読み込みます (この設定とは別。利用者の求め、html-external-scripts-2026-12-11.md)。


## ビューアの選ばれかた

フルプレビューは、拡張子とメタデータを見て、次の優先順位でビューアを選びます
(実装: 優先順は `apps/frontend-web/src/components/FileExplorer/Preview/planPreviewBody.ts` とそのテスト、ビューア登録は `FileExplorer/Viewers/Registry.tsx`、拡張子の表は `apps/frontend-web/src/utils/fileExtensions.ts`)。

1. 一般的な画像と、専用ビューアの無い動画 (動画の拡張子は 63 種) → インラインメディアページ (ズーム可能画像 / 動画プレイヤー + メディア情報シート)
2. 専用ビューアのレジストリ (PSD、3D、DICOM、EPUB など形式ごとの専用ビューア)。拡張子だけでは決まらないもの (`.xml` の楽譜、`.meta` の TensorFlow / Unity、`.gb` の GenBank / Game Boy など) は中身を見て振り分けます
3. アーカイブ (zip 内が Gerber なら基板ビューア、ROM ならエミュレータ)
4. ROM ファイル → ブラウザ内エミュレータ
5. テキストファイル → コードエディタ (Monaco)
6. バイナリファイル → HEX ダンプ + 逆アセンブラ
7. ブラウザで再生できない音声 → サムネイル・メディア情報・ダウンロード
8. フォールバック (内容からテキスト/バイナリを自動判定)

動画の拡張子なら 1 の動画プレイヤーで開きそうですが、専用ビューアのある拡張子は 2 のビューアで開きます。`swf` は Flash (Ruffle)、`flv` `m2ts` `mts` は mpegts.js のプレイヤー、サーバーのメタデータで映像が無いと分かった `webm` は音声プレイヤーです。`dv` は歌声合成のプロジェクトとして開きます (DV 形式の動画も同じ拡張子を使いますが、中身は見ません)。

`ts` は拡張子では決めません。先頭 612 バイトを Range で読み、0x47 (MPEG-TS の同期バイト) が 188 / 192 / 204 バイトおきに並んでいれば動画として 1 で、そうでなければ TypeScript として 5 で開きます (実装: `FileExplorer/utils/mpegTsSniff.ts`)。

5 と 8 の判定では、ファイルの先頭 64 KiB だけを Range で読みます。先頭がバイナリなら、拡張子がテキストでも HEX ダンプで表示します。

テキストは 8 MiB まで読みます。それを超えるファイルは先頭 8 MiB を読み取り専用で表示します (途中までの本文を保存すると、残りが消えるため)。UTF-8 でないテキスト (Shift_JIS / EUC-JP) も読み取り専用です (UTF-8 で書き戻すと、読み替えられなかった文字が失われるため)。実装は `FileExplorer/utils/previewText.ts` です。

詳細のサイドバーに出るのはサムネイルだけです。

---

## 画像

対応拡張子:
`png` `jpg` `jpeg` `jpe` `jfif` `gif` `apng` `webp` `avif` `bmp` `svg` `ico` `cur` `ani` `icns` `tif` `tiff` `heic` `heif` `jxr` `jxl` `jp2` `j2k` `j2c` `jpc` `exr` `hdr` `dds` `tga` `ktx` `ktx2` `pam` `pbm` `pgm` `pnm` `ppm` `xbm` `xpm` `psd` `psb` `xcf` `eps`
および RAW 形式: `arw` (Sony) `cr2` `cr3` (Canon) `dng` `nef` (Nikon) `orf` (Olympus) `raf` (Fuji) `rw2` (Panasonic) `pef` (Pentax) `srw` (Samsung) `rwl` (Leica) `3fr` (Hasselblad) `fff` (Imacon) `iiq` (Phase One) `mrw` (Minolta) `erf` (Epson) `kdc` `dcr` (Kodak) `mef` (Mamiya) `mos` (Leaf) `nrw` (Nikon) `sr2` `srf` (Sony)。サーバーが ImageMagick (LibRaw) で復号して WebP/JPEG の派生を作る。`.dcr` は先頭が TIFF のときだけ (Director の `.dcr` は別のビューア)。`.x3f` (Sigma) と `.gpr` (GoPro) は ImageMagick 7.1.2 + LibRaw 0.21.5 が復号できず対象外

![画像プレビューと EXIF 表示](./assets/EXIF.gif)

- ホイール / ピンチで最大 16 倍までズーム、ドラッグでパン
- スクロールするとメディア情報シートが出ます。EXIF (カメラのメーカー・機種、ISO、F 値)、GPS 位置情報 (緯度経度・高度)、解像度、顔タグ (写真 AI が検出した人物) を表示します
- OCR 領域選択 — 画像を長押しすると、OCR 済みの段落・表・図の領域が出ます。領域をタップして選び、もう一度タップするとコピーします (図は画像としてコピー)。回転して表示している間は使えません
- まず低解像度のプレビュー (サーバーが自動生成する WebP サムネイル・派生プレビュー) を表示し、メニューからオリジナルを読み込めます
- RAW 形式など、ブラウザが直接表示できない形式は、サーバーが生成したサムネイルで表示します

### 専用画像ビューア

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| Photoshop | `psd` `psb` | ブラウザでレイヤーを合成。レイヤーツリーで表示/非表示を切り替え (クリッピングレイヤー対応)、PNG としてダウンロード。ブラウザで読めないもの (16 ビットの RLE など) は、サーバーの ImageMagick が 1 枚に合成した画像を出す (レイヤーは出ない) |
| GIMP | `xcf` | レイヤーツリー付きの合成表示、PNG としてダウンロード |
| ゲームテクスチャ | `dds` `tga` | TGA はブラウザでデコード、DDS はサーバーが描いた画像で表示。どちらもパンとズーム |
| アニメーションカーソル | `ani` | ブラウザでフレームを読み、ファイルの速さと順で再生する。一時停止・コマ送り・速さ (1×・2×・0.5×)・パンとズーム。サムネイルは最初のフレーム (サーバーの小さいパーサが読む) |
| Netpbm / X11 | `pbm` `pgm` `ppm` `pnm` `xbm` `xpm` | ブラウザでデコードして表示 |
| ペイント / デザイン | `kra` (Krita) `ora` (OpenRaster) `clip` (Clip Studio) `sketch` `xd` `procreate` | ファイルに埋め込まれた統合プレビュー画像を取り出して表示、PNG としてダウンロード |
| iWork | `pages` `numbers` `key` | 埋め込みプレビュー (画像 / QuickLook PDF) を取り出して表示 |
| Illustrator | `ai` | PDF 互換データをブラウザの PDF ビューアで表示 |

![psd 表示](./assets/psd.png)

---

## 動画

ブラウザ再生対応: `mp4` `webm` `ogv` `mov` `mkv` `m4v` (`.ogg` は音声プレイヤーで開く)
それ以外にも `avi` `wmv` `264` `265` など、あわせて 63 の動画拡張子を認識し、専用ビューアのあるもの (「ビューアの選ばれかた」) を除いてインラインの動画プレイヤーで開きます。形式変換はサイドバーのメニューから行えます。

- フルスクリーン再生、ポスター画像表示
- 文字起こしパネル (音声の節) の表示切替
- 低解像度の派生プレビュー動画を優先再生し、メニューからオリジナルに切替可能 (再生を続けたまま、位置と音をそろえてから替わる)

`m2ts` `mts` `flv` は mpegts.js のプレイヤーで再生します (コンテナを、ブラウザの MSE で再生できる形に詰め替える)。


---

## 音声

ブラウザ再生対応: `mp3` `wav` `ogg` `m4a` `flac` `aac` と、映像の無い `webm` (サーバーのメタデータで分かったとき)
それ以外にも `aiff` `ape` `dsf` `opus` `wma` など、あわせて 56 の音声拡張子を認識します。ブラウザで再生できない形式は、サムネイル・メディア情報とダウンロードを表示します (再生はしない)。

![音声プレイヤー](./assets/Audio.png)

- スペクトラム / オシロスコープ / アートワークを切り替えられるビジュアライザ
- 音量・ミュート

![イコライザ](./assets/EQ.png)

- 17 バンドグラフィックイコライザ (25 Hz〜24 kHz)。再生中の音声にリアルタイムで適用できます


- 文字起こしパネル — AI インデックス (AI-Router の Whisper) が生成した文字起こしを、セグメントごとに表示します。時刻をクリックするとその位置にシークし、再生中のセグメントが自動でハイライトされます。音声と動画の両方にあり、共有リンクから開いたときも使えます

---

## 音楽制作系

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| MIDI | `mid` `midi` | サウンドフォント (WebAudioFont。音色は外部のサービスからデータとして読み、そのサービスのスクリプトは実行しない。外部サービスを止めると内蔵のシンセ音源で鳴らす) による再生、トラック別カラーのピアノロール表示、トラックごとのミュート/ソロ、軽量再生モード |
| 楽譜 (MusicXML) | `xml` `musicxml` `mxl` | OpenSheetMusicDisplay による五線譜レンダリング、MIDI プレイヤー (DAW) タブ、編集・保存できるソースタブ。`.xml` は楽譜のときだけこのビューアで開く |
| 楽譜 (ABC、YuE2 の方言) | `abc` | 音楽生成で作った楽譜。サーバーが方言の解析器で MusicXML にし、MusicXML と同じ 3 つのタブ (楽譜・DAW・文字) で見る。小節・調・拍子・テンポ・長さ・区切り・和音を 1 行で出し、誤りは文字のタブに行と小節つきで並ぶ。文字のタブの編集は保存前から描き直す。中身が文字で `X:` の行があるときだけこのビューアで開く (`.abc` は 3D の Alembic でもある) |
| ボーカロイド / UTAU | `vsqx` `vpr` `vsq` `ust` `ustx` `ccs` `svp` `s5p` `dv` `ppsf` `tssln` `ufdata` | プロジェクトを共通形式 (UfData) に変換し、WORLD (WebAssembly) と同梱の UTAU 音源 1 つでブラウザ内で歌声を合成して再生。ピアノロールと歌詞を表示し、ノート単位の合成進捗を表示 |
| トラッカー / チップチューン | `mod` `xm` `s3m` `it` `mptm` `mtm` `med` `okt` `669` `umx` など 27 形式 | libopenmpt (WebAssembly) によるブラウザ内再生。シーク、Order/Pattern/Row 表示、ソングメッセージ表示 |
| FM 音源・ゲーム音楽 | PC-98: `m` `m2` `mz` (PMD)・`m26` `m86` `opi` `ovi` `ozi` (FMP)。MSX: `kss` `mgs` (MGSDRV)・`muc` (MUCOM88 の MML。音は近似)。X68000: `mdx`。ゲーム機・PC: `nsf` `nsfe` `hes` `spc` `gbs` `ay` `sap`。DX7/TX81Z の音色: `syx` | チップのエミュレーション (WebAssembly) をブラウザの Worker と AudioWorklet で動かして再生。チャンネルごとのメーター・鍵盤・ミュート/ソロ、FM の音色の表 (GME 系は声の一覧)、シーク・ループ回数、複数曲の送り (NSF など)。`.m` `.m2` `.mz` `.mdx` `.muc` `.syx` は他の形式と拡張子が重なるので、中身が曲のときだけこのビューアで開く。付属ファイル (`.ppc` `.pdx` など) は同じフォルダから自動で取る。PPS・P86 は鳴らさず「対応していない種類」と画面で言う。エンジンごとのライセンス表示は「このプレーヤーについて」に出る。詳細は [fm-audio.md](./fm-audio.md) |
| プレイリスト | `m3u` `m3u8` `pls` `cue` | トラック一覧表示。同フォルダの音声ファイルを自動で探し、その場で連続再生 (CUE はトラック位置へシーク)。HLS の `m3u8` は hls.js で再生 |

Utaformatix 変換モーダルから、上記のボーカロイド系形式と MIDI / MusicXML の相互変換 (歌詞変換・音素マッピングプリセット付き) もできます (`ppsf` `tssln` は読み込みだけで、書き出し先には選べない)。

![Midi再生](./assets/midi.png)

---

## Office 文書・PDF

Office 文書の拡張子:
`doc` `docx` `docm` `dotx` `dotm` `xls` `xlsx` `xlsm` `xltx` `xltm` `xlsb` `ppt` `pptx` `pptm` `potx` `potm` `ppsx` `pps` `odt` `ods` `odp` `odf` `odg` `ott` `ots` `otp` `fodt` `fods` `fodp` `vsd` `vsdx` `wpd` `rtf` `csv` `wps` `wpt` `et` `ett` `dps` `dpt`

WPS Office (`wps` `wpt` `et` `ett` `dps` `dpt`) も Collabora (LibreOffice) で開きます。WPS Office が書く旧式のバイナリ (Word/Excel/PowerPoint 97 互換) と Microsoft Works の `.wps` を読めます。Kingsoft 独自の旧形式 (WPS Office 2005 以前の `.wps`) は読めない場合があります。

Office 文書は Collabora Online (WOPI) で開き、表示だけでなくブラウザの中で編集もできます。共有リンクから開いたときは読み取り専用です。

PDF (`pdf`) はブラウザ内蔵の PDF ビューアで表示します (編集はできない)。

![オフィス](./assets/xlsx.png)

---

## テキスト・コード

`txt` `md` `rs` `py` `js` `tsx` `json` `yml` `toml` `sh` `css` `html` `go` `rb` `c` `cpp` `sql` `xml` `log` `php` `ps1` `kt` `cs` `java` `tex` `diff` `patch` など、約 100 の拡張子をテキストとして開きます (`ts` は中身で決める。「ビューアの選ばれかた」を参照)。

- Monaco Editor (VS Code と同じエディタ) による、構文ハイライト付きの表示と編集
- リアルタイム共同編集 — Yjs (CRDT) + WebSocket で、複数人が同じファイルを同時に編集できます
- 「編集 / プレビュー / 分割」の表示モード切替 (分割比はドラッグで変更可能)

プレビュータブの表示は、形式ごとに次のとおりです。`Viewers/Code/editorPreviews.tsx` の表の行の順に、名前で決まるもの、中身で決まるもの (名前で決まらない JSON・XML・YAML・Unity)、最後に中身の CSV の順で、先に当たったものを出します。プレビューの部品は、開いたときに読み込みます。

| 形式 | プレビュー内容 |
| --- | --- |
| Markdown (`md` など) | レンダリング表示 (Mermaid 図・KaTeX 数式対応) |
| HTML | サンドボックスの iframe で表示。スクリプトのある文書は、開いたときからスクリプトを動かす (専用のページの中で)。`https:` の外のスクリプト・スタイル・フォント・画像は読み込み、文書自身の通信 (`fetch`・WebSocket ほか)・`http:`・外の音と動画は CSP で止める。読み込みのアドレス・ページの移動・ポップアップで、埋め込んだファイルの中身を外へ送ることは止められない。相対パスで参照しているファイルは埋め込んで出す |
| TSX / JSX | Sucrase でその場でコンパイルし、React コンポーネントとして実行 |
| CSV (中身から判定) | テーブル表示。拡張子の無い・言語の決まらないテキストで、フィールドの数が揃った複数のレコードのときだけ (`.csv` は Collabora で開く) |
| JSON / JSON5 / YAML / TOML / INI / XML | 折りたたみ可能な構造ツリー |
| LaTeX (`tex`) | 本文と数式のレンダリング (数式は KaTeX) |
| `diff` `patch` | 色付き差分表示 |
| JSON Lines (`jsonl` `ndjson`) | レコードをテーブル表示 (列は自動検出) |
| Graphviz (`dot` `gv`) | Graphviz (WebAssembly) でグラフをレンダリング |
| AsciiDoc (`adoc` `asciidoc`) | asciidoctor.js によるレンダリング表示 |
| Mermaid (`mmd`) / PlantUML (`puml` `plantuml` `pu`) | 図のレンダリング (PlantUML は外部の描画サーバー。既定は plantuml.com で、管理画面の外部サービスで変えられる) |
| 字幕 / 歌詞 (`srt` `vtt` `ass` `ssa` `lrc`) | タイムコード付きのキュー一覧表示 (話者名は ASS / SSA の Name 欄) |
| Unity (`unity` `prefab` `asset` など) | Unity YAML の構造ツリー / シェーダーグラフ表示。`.meta` は YAML ならここ、それ以外は Netron |
| osu! 譜面 (`osu`) / StepMania (`dwi`) | 曲情報・難易度などのメタデータ表示 |
| UI 定義 (`qml` `xib` `storyboard` `ui` `dialog`) | UI 構造ツリー (2 階層まで開いた状態で表示) |
| 拡散 MRI の勾配 (`bval` `bvec`) | 勾配方向の 3D プロット |
| Gaussian cube (`cube`) | ヘッダー (タイトル・格子・原子の数) だけを表示。ボリュームは描かない |

![Markdown の分割表示](./assets/MD.png)

---

## バイナリ・データベース

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| バイナリ | `bin` `exe` `so` `dll` `elf` `o` `class` など + 内容から自動判定 | 仮想スクロールの HEX ダンプ。実行ファイル (`exe` `dll` `so` `dylib` `elf` `o` `obj` `out` か、PE / ELF / Mach-O の先頭) には Capstone による x86 / x86-64 の逆アセンブラのタブが付く。WebAssembly には WABT によるテキスト表示のタブが付く |
| SQLite | `db` `sqlite` `sqlite3` `db3` (ROS 2) `aup3` (Audacity) `sut` (Clip Studio のブラシ) `anki2` | テーブル一覧と内容 (先頭 100 行) をテーブル表示 (サーバー API 経由) |
| ML モデル | `onnx` `tflite` `safetensors` `gguf` `pt` `pth` `h5` `pb` など約 70 パターン | ローカル同梱の Netron でモデルのグラフ構造を可視化 (`.h5` は HDF5 の署名があり Keras の印 (`keras_version` など) が無いときは HDF5 のビューアが先に取る) |
| Parquet | `parquet` | hyparquet によるテーブル表示 (100 行ごとのページング。Range で要る列だけを読む) |
| 証明書 | `pem` `crt` `cer` `der` `csr` | X.509 証明書 / CSR のフィールド表示 (サブジェクト、発行者、有効期間、SAN、期限切れ警告)。マルチブロック PEM 対応 |
| メール | `eml` `mbox` / `msg` (Outlook) | ヘッダ・本文 (HTML はサンドボックス表示)・添付ファイルのダウンロード。mbox はメッセージ一覧から選択 |
| カレンダー | `ics` | 予定一覧 (日時・場所・主催者・繰り返し) |
| 連絡先 | `vcf` `vcard` | 連絡先カード表示 (電話・メールはリンク) |
| Web アーカイブ | `mht` `mhtml` | サンドボックスで表示 (スクリプトは取り除く) |
| HTTP Archive | `har` | リクエスト一覧とタイミングのウォーターフォール、エントリごとのヘッダ |
| プロパティリスト | `plist` | XML とバイナリ (bplist) の構造ツリー |
| gzip | `gz` `svgz` | ブラウザで展開し、中の名前の専用ビューアで表示 (中身を受け取れるもの: 配列・KiCad・EAGLE・xschem・VCD・PCAP・FITS・地図・MIDI・楽譜)。当たらなければ画像・テキストで表示し、それ以外はダウンロード (`.tar.gz` はアーカイブ、`.nii.gz` は脳画像) |

![Netron](./assets/NETRON.png)

---

## 3D・CAD・エンジニアリング

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| 3D モデル | `glb` `gltf` `obj` `fbx` `stl` `ply` `3ds` `3mf` `usdz` `dae` `pcd` `xyz` `vtk` `wrl` `vrm` | Three.js による表示。回転/ズーム (OrbitControls)、自動回転、グリッド、同フォルダのテクスチャを自動で探す |
| 3D モデル (追加) | `mqo` `mqoz` (Metasequoia)・`x` (DirectX テキスト形式と、バイナリの `bin ` 形式。tzip/bzip の圧縮形は未対応)・`md2` (待機アニメ)・`md3` (フレーム 0)・`md5mesh` (束縛姿勢)・`md5anim` (骨組みの線を関節から親へ、フレームごとに動かして再生。面は無い。md5mesh とは別に開く)・`iqm` `b3d` `ms3d` `off` (COFF・NOFF・色付き)・`smf` `msh` (Gmsh 2.2・4.0・4.1。ASCII・バイナリ。体積メッシュは外面、物理タグ・実体タグで色分け)・`amf` (XML か zip) | 既存の 3D ビューア (回す・拡大・頂点と面の数)。`.amf` は DSMI/ASYLUM のトラッカー音源と、`.x` `.off` `.smf` `.msh` は他の用途と重なるので、先頭の数バイトが 3D の形式のときだけ開く (`.amf` は `<?xml`・`<amf`・`PK`) |
| VTK XML | `vtu` `vtp` `vti` `vtr` `vts` `vtm` `pvd` | 3D ビューア。ascii・base64・zlib・appended の DataArray、非構造格子は外面、vti は中央断面、vtr/vts は外面。点データとセルデータをカラーマップで色付け (配列の選択と凡例)。vtm・pvd は兄弟のファイルを読む (pvd は最初の時刻) |
| GIFTI | `gii` | 3D ビューア。POINTSET + TRIANGLE の表面、それ以外の配列 (形・曲率など) は色付け。形の無いファイル (shape/func/label のみ) は説明付きのエラー |
| 配光 | `ies` `ldt` | 配光ビューア (極座標の C0-C180 / C90-C270 断面、ビーム角・照射角、光度表、元のテキスト) |
| X3D | `x3d` | x3dom による表示 |
| CAD (STEP) | `stp` `step` | OpenCASCADE (WebAssembly) でメッシュ化して 3D 表示。メッシュ化は Web Worker の中で行う (ページのスレッドを止めないため。また、CAD カーネルを読み込むコードが eval を使うので、ページの CSP の外に置くため) |
| CAD の B-rep | `iges` `igs` `brep` `brp` `fcstd` | STEP と同じ occt-import-js の経路 (ReadIgesFile / ReadBrepFile)。FCStd は zip の Document.xml のオブジェクトの木と `*.brp` の形を一緒に表示 (最大 64 形) |
| モーションキャプチャ | `bvh` `amc` `c3d` | 3D で骨格 (BVH、ASF+AMC) またはマーカーの点 (C3D) を再生・一時停止・位置スライダーで動かす。AMC は同じフォルダの `.asf` を読み、無ければ関節角の表。C3D は Intel/DEC/MIPS・int16/float32。アナログのチャンネル (力板・筋電) は「マーカー / アナログ」の切り替えで曲線に (ANALOG:OFFSET / SCALE / GEN_SCALE を適用) |
| モーションキャプチャ (OpenSim) | OpenSim TRC / MOT / STO / OSIM | `trc` `mot` `sto` `osim` | `.trc` はマーカーの点群、`.mot`/`.sto` は列を選んで曲線を重ね描き、`.osim` はモデルの剛体と関節の木。`.trc` は Vector CAN トレース、`.sto` は Stockholm 整列と共有で、OpenSim のヘッダのときだけ |
| 3D Gaussian Splatting | `splat` `ksplat` `spz` | three.js で奥から手前に並べ替えた異方性ガウスの描画 (カメラが動いたときだけ並べ替え、40 万点まで間引く)。「点群」ボタンで簡易表示に切り替え。`.ksplat` は圧縮レベル 0・1・2 (バケット + 半精度。球面調和は読まない)、`.spz` は版 2/3 |
| 文書のマークアップ | `rst` `rest` `org` `wiki` `mediawiki` `textile` `creole` `pod` `man` `1`-`9` `mdoc` (BSD の mdoc も) `texi` `texinfo` `docbook` `dbk` `enex` `abw` `zabw` `hwpx` | 整形した本文 + 目次 + 元のテキスト。Org は見出しを折りたため、todo/タグ付き。HTML 文字列は作らず React の木で描く (ENEX の ENML も同じ。DOMPurify は不要)。`.1`-`.9` は他の用途と重なるので、先頭に man のマクロ (`.TH` `.SH` `.PP` `.TP` など) があるときだけ開く。`.hwp` は非対応 `.mdoc` (BSD mdoc。頭が `.Dd`/`.Dt`/`.Sh` のときだけ)。 |
| 文献 | `bib` `ris` `enw` `nbib` `csl` | 一覧 (著者・年・題名・誌名・DOI リンク)、検索・種類・年で絞り込み、並べ替え、1 件の詳細。BibTeX の @string と LaTeX アクセント解決。`.csl` は引用様式の情報 (CSL-JSON も可) |
| Obsidian Canvas | `canvas` | カードと線を座標どおりに配置、パン・ズーム、text カードは簡易 Markdown |
| アウトライン・マインドマップ | `opml` `mm` `xmind` `smmx` `mmap` | 中心から左右に広がる SVG とアウトライン、OPML の購読一覧は表 |
| OpenXPS | `xps` `oxps` | ページ送り・パン・ズームで Path / Glyphs / 画像を SVG に描く (埋め込みの `.odttf` フォントは GUID で戻して登録し、文字に使う。無いフォントは近い総称ファミリー) |
| CAD (DXF) | `dxf` | 2D 図面ビューア (LINE / POLYLINE / 円弧 / 楕円 / スプライン / 文字 / ブロック参照など)。パン・ズーム、レイヤー色対応 |
| MagicaVoxel | `vox` | ボクセルモデルを 3D 表示 (パレット色・複数モデル対応、自動回転) |
| MMD | `pmx` `pmd` | MMD モデル表示。開いたモデルに `vmd` (モーション)・`vpd` (ポーズ)・音声をドロップすると、VMD モーションを再生し音声と同期する。物理演算トグル |
| G-code | `gcode` `gc` `nc` `ngc` | 3D プリンタのツールパスをレイヤー別に 3D 表示 (レイヤースライダー付き) |
| Gerber | 基板データの zip | PCB のレイヤー合成表示、レイヤーごとの表示切替 |
| KiCad / EAGLE / xschem | `kicad_pcb` `kicad_sch` `kicad_sym` `kicad_mod` `kicad_pro` `kicad_prl` / `sch` `sym` `lib` `net` `brd` `lbr` | 基板・回路図・シンボル・フットプリント・ネットリストの表示。`sch` などの複数のツールが使う拡張子は中身を見てツールを決め、決まらなければテキストとして表示 |
| GDSII / OASIS | `gds` `gds2` `gdsii` `oas` `oasis` | IC レイアウトの 2D 表示と、層を押し出した 3D 表示。OASIS は先頭 13 バイト `%SEMI-OASIS\r\n` で GDS と分ける (CBLOCK・繰り返し・モーダル変数に対応、台形の一部は近似) |
| Jw_cad | `jww` | 2D の図面 (線・円弧・円・文字・ブロック、レイヤー表示の切り替え)。座標は用紙の mm。`.jwc` は読めない |
| SXF | `sfc` `p21` | 土木 CAD の交換形式 (SXF のコメント部。線・折れ線・円・円弧・楕円・文字・複合図形)。AP202 の幾何だけのものは情報の表のみ。先頭で判定 (`.sfc` は SNES ROM、`.p21` は STEP と共有) |
| ScanNCut | `fcm` | 切り抜きの線をそのまま描く |
| Specctra | `dsn` | 基板の外形・層・パッド・配線・ビア。先頭 `(pcb` で判定 (OrCAD と共有) |
| IPC-2581 | `cvg` `ipc2581` | 基板の外形・層ごとの線・パッド・穴・部品 |
| ODB++ | `features` (拡張子なし) | 層の図形ファイル 1 つ (線・パッド・円弧・文字・面)。中身が ODB++ のときだけ。tgz/zip まるごとは対象外 |
| ANSYS / Nastran / ACIS | `rst` `op2` `sat` `sab` | 描かずに中身の一覧 (ヘッダ・文字列・テーブル名・要素の種類)。ACIS は頂点を点群で表示。`.rst` は先頭 8 バイトで判定 (reStructuredText と共有) |
| CAE のメッシュ | `cas` `unv` `inp` `bdf` | Fluent (ASCII)・I-DEAS・Abaqus・Nastran のメッシュを 3D で (固体は外側の面、辺を重ねる)。中身で判定 (INCLUDE の外部ファイルは読まない)。`.bdf` は BioSemi の EDF・ビットマップフォントと共有 |
| Blender | `blend` | 保存されたサムネイル、SDNA からデータブロックの一覧 (オブジェクト・メッシュ・マテリアル…)、メッシュを 3D で (2.8〜3.5 の MVert/MPoly/MLoop と 3.6 以降の属性レイヤー、gzip/zstd 可) |
| OpenUSD | `usda` `usd` `usdc` | prim の木、ステージのメタデータ、Mesh と Cube/Sphere/Cylinder/Cone/Capsule を xformOp で置いて 3D で (参照・バリアントは辿らない)。`.usd` `.usdc` も: `#usda` ならこれまでの読み手、`PXR-USDC` (crate) は版・セクション・トークン表 (名前・属性・資産のパス) まで (prim の木は読まない)。 |
| Alembic | `abc` (`Ogawa` の印) | Ogawa のオブジェクトの階層とスキーマ、アーカイブのメタデータ (範囲読みなので数 GB でも開く)。形は描かない |
| Maya | `ma` `mb` | MEL のノードの木 (DAG と種類別)、頂点・辺・面が書かれたメッシュを 3D で。`.mb` は IFF のチャンクの木 |
| Houdini | `hip` `hiplc` `hipnc` `bgeo` | cpio または MIME のアーカイブからノードの木と保存した版・フレーム範囲。`.bgeo` は JSON とバイナリ JSON の点・多角形を 3D で (96MiB を超えると先頭の情報だけ。`.bgeo.sc` は対象外) |
| LightWave | `lwo` `lws` | lwo は three の LWOLoader で 3D (LWO2/LWO3)。lws はオブジェクト・ヌル・ライト・カメラの一覧とフレーム範囲 |
| MaterialX / Substance | `mtlx` `sbs` | ノードグラフ (SVG。sbs はファイルの位置どおり)、使うテクスチャの一覧。`.sbsar` は対象外 |
| Live2D | `model3.json` `motion3.json` | model3 は moc・テクスチャ・表情・モーション・当たり判定の一覧、motion3 はパラメータの曲線 (ベジェを標本化) |
| 埋め込みのサムネイル (中身は描かない) | `max` `sldprt` `sldasm` `slddrw` `ipt` `iam` `idw` `f3d` `f3z` `skp` `rvt` `rfa` `dwg` `mxd` `afdesign` `afphoto` `afpub` `fig` `cdr` `cmx` `indd` `pub` `graffle` `fla` | ファイルが自分で持つプレビュー画像 (OLE の SummaryInformation・RevitPreview・DWG のヘッダ・zip の thumbnail・InDesign の XMP・RIFF DISP・本体の PNG) と作成者・日付・版・入れ物の名前。`.pub` `.max` `.mxd` は OLE の印、`.fig` は zip か `fig-` の印で分ける |
| Vensim | `mdl` | [WebVensim](https://github.com/sskrc/WebVensim) のエディタで開く。モデル図の編集・式・シミュレーション (SyntheSim のスライダー)・グラフと表・ループ分析・感度分析をブラウザの中で行い、ヘッダの保存か Ctrl+S で `.mdl` に書き戻す。開いている間にファイルが書き換わると (チャットの編集など)、変わった所だけを図に反映する。スマホ幅では WebVensim のスマホ向けの配置 (図を全画面・ツールは下に横一列・パネルは下から出るシート) になる。共有リンクの訪問者は閲覧だけ。Simulink の `.mdl` (`Model {`) はテキストとして開く。エディタは WebVensim のリリースの束 (`web-assets.manifest.json`) で、通信は一切しない |
| DICOM | `dcm` | 医用画像ビューア (dwv) で表示 (表示だけで、ウィンドウ調整などのツールは無い) |

![STL の 3D 表示](./assets/3D.png)

---

## 科学・工学の専門形式

どれもファイルの解析と描画をブラウザの中で行います (バックエンドは中身を配信するだけ)。拡張子が他の形式と重なるものは中身を見て判別し、違う形式ならその旨を表示します。

| 分野 | 形式 | 拡張子 | 機能 |
| --- | --- | --- | --- |
| デジタル回路 | VCD (Value Change Dump) | `vcd` `fst` `ghw` | iverilog / Verilator / GHDL などの波形。スコープ別の信号ツリー、バスの値表示 (16 / 2 / 10 進・符号付き)、x / z の色分け、時間軸ズーム・パン、カーソル位置の値一覧。FST (GTKWave。zlib・LZ4・fastlz・二重 LZ4・gzip の包み、エイリアスの表 1・2) と GHW (GHDL。型の表・レコード・配列・列挙の名前・整数・実数) も同じ画面で開く。1 ビットは線、バスは値の帯、列挙と文字列は名前、実数は数値 |
| 化学・構造生物 | PDB / mmCIF / 小分子 CIF / SDF / MOL / MOL2 / PQR / GRO | `pdb` `ent` `cif` `mmcif` `sdf` `mol` `mol2` `pqr` `gro` | 分子を 3D 表示 (球棒 / 空間充填 / スティック / 線)。元素・鎖・残基・B 因子の色分け、結合の自動推定、モデル / SDF レコード切替と SDF の属性、原子クリックで情報、結晶は単位格子を表示 |
| 生命情報 | FASTA / FASTQ / GenBank | `fasta` `fa` `fna` `faa` `ffn` `frn` `fas` `fastq` `fq` `gb` `gbk` `genbank` | レコード一覧と統計 (N50 / GC / 組成 / 長さ分布)、塩基着色の配列表示、相補鎖・6 フレーム翻訳、IUPAC モチーフ検索、FASTQ の位置別品質、GenBank の特徴マップと表 |
| 天文 | SER 動画 | `ser` | 先頭 `LUCAM-RECORDER` で判定 (Java の直列化と重なる)。枠の送り・再生 (末尾の時刻の表からレート)・ヒストグラムと引き伸ばし (自動 / 手動の黒点・白点・ガンマ)・8/16 ビットのモノクロ・ベイヤー 4 種 (双線形)・RGB/BGR。必要な枠だけを範囲読み。観測者・機材・望遠鏡・開始時刻。ADV (IOTA) は見送り |
| 玩具・模型 | LEGO | `ldr` `mpd` `io` `lxf` `lxfml` | LDraw のテキスト (`ldr` `mpd`、頭で判定): 部品の一覧 (部品番号 × 色 × 個数、色は LDraw の標準色表)・部分模型の木・組み立ての段ごとの部品と置き場所の箱 (three.js、部品の形は LDraw の部品ライブラリが要るので描かない)・元のテキスト。LDD の `lxf` (zip の `IMAGE100.LXFML` と絵) と `lxfml`、Studio の `io` (zip の `model.ldr` と絵。パスワード付きは理由を出して開かない) |
| 天文 | FITS | `fits` `fts` | 画像 (zscale / パーセンタイル切り、linear / log / sqrt / asinh / 平坦化、カラーマップ、キューブの面送り)、TAN の WCS で赤経・赤緯を表示、ヘッダ表、BINTABLE / TABLE |
| ゲノム | VCF / BCF | `vcf.gz` `bcf` | ヘッダ定義・変異の表・染色体ごとの件数・区間のトラック描画 (`.vcf` 単体は vCard なので対象外) |
| ゲノム | BED / bedGraph / WIG / bigWig / bigBed | `bed` `bedgraph` `wig` `bigwig` `bigbed` `bb` `bw` | 染色体を選びズーム・パンするトラック。bigWig はズームレベルの要約と R ツリーで範囲読み。`.bw` `.bb` は中身で判定 (`.bw` は SGI 画像と共有。先にこちらが見る) |
| ゲノム | GFF / GTF | `gff` `gff3` `gtf` | 遺伝子・転写産物・エクソンの木と遺伝子モデルの描画 |
| 系統樹 | Newick / NHX / PhyloXML / NEXUS | `nwk` `newick` `nhx` `phyloxml` `nex` `nexus` | 矩形・円形・枝長の有無・支持値・クレードの折りたたみ。NEXUS の DATA は配列として表示 |
| 多重配列アライメント | Clustal / Stockholm / MSF / MAF | `aln` `clustal` `sto` `stockholm` `maf` `msf` | 残基の色・保存度・コンセンサス・差分表示。`.sto` は `# STOCKHOLM`、`.maf` は MAF の中身で判定 |
| 計測波形 | Sanger シーケンス波形 | `ab1` `abi` `scf` | 4 色クロマトグラム + 塩基呼び出し + 品質値バー。横ズーム・パン |
| 計測波形 | フローサイトメトリー | `fcs` `lmd` | FCS 2.0/3.x。パラメータ選択・1D ヒストグラム・2D 密度散布・対数/線形 |
| 計測波形 | JCAMP-DX | `jdx` `dx` `jcamp` | XYDATA (SQZ/DIF/DUP/PAC)・XYPOINTS・PEAK TABLE・NTUPLES。ズーム。元テキスト切替 |
| 計測波形 | GRAMS SPC | `spc` | 新 (0x4B/0x4C)・旧 (0x4D) 形式。複数サブファイルは選択。SNES の `.spc` とは中身で分け、そちらは FM 音源のビューアで開く |
| 計測波形 | 地震波形 | `mseed` `mseed3` `miniseed` `seed` `sac` `segy` `sgy` | miniSEED 2 と 3 (Steim1/2・int・float) はチャンネル選択、SAC (バイナリ/ASCII)、SEG-Y は EBCDIC ヘッダ + 濃淡/ウィグル |
| 計測波形 | 物理検層 | `las` `dlis` | LAS 1.2/2.0/3.0。曲線を並べた検層図 (深度が縦)。LiDAR の `.las` とは先頭 `~V` で分ける。DLIS (RP66) は最大のフレームを検層図に (深さ/時間 × 曲線。配列の曲線は要素 8 つまで)、原点 (井戸・フィールド・会社・実行) とパラメータは情報表、全部の集合は元のテキストの表示。TIF 付きの形と暗号化は未確認 |
| 地図・軌跡 | IGC | `igc` | B レコードの軌跡 + GPS/気圧高度のグラフ + 課題の旋回点 (C レコード) |
| 地図・軌跡 | スポーツログ | `tcx` `crs` `pwx` `hrm` | 軌跡 + 高度・心拍・パワー・ケイデンス・速度のグラフ + ラップ表。`.hrm` は位置が無いので心拍 (または R-R 間隔) のグラフだけ |
| 地図・軌跡 | GPS 生ログ | `nmea` `nmea0183` `ubx` | GGA/RMC・NAV-PVT/POSLLH から軌跡 + 高度・衛星数・速度 + メッセージ表 |
| 地図・軌跡 | AIS | `ais` | !AIVDM の 6bit を解き、型 1/2/3/18/19 の位置を船 (MMSI) ごとの軌跡に。型 5・24A で船名・船種 |
| 地図・軌跡 | WKT / WKB | `wkt` `wkb` `ewkb` | 地図に描く。SRID があれば変換、度でない座標は平面図 |
| 地図・軌跡 | CityJSON / CityGML | `city.json` `citygml` `gml` | 建物の足跡を地図に。EPSG は 4326 系・3857・UTM・日本の平面直角を自前で逆変換。ほかは平面図。`.gml` は中身で判定 (グラフの GML と共有) |
| 地図・軌跡 | 数値標高モデル | `hgt` `bil` `flt` `asc` `dem` | 陰影段彩の画像 + 標高の凡例。位置が分かれば (hgt はファイル名、bil/flt は .hdr/.prj、asc はヘッダ) 地図に重ねる。`.asc` は ASCII グリッドの中身で判定 `.dem` は USGS の ASCII DEM (頭の type A レコードで判定。UTM は地図なし、地理座標は地図に重ねる。Doom/Quake のデモ録画などはテキスト/16 進)。 |
| 地図・軌跡 | SIMA | `sim` `sima` `apa` | 点と区画を平面図に (系番号が不明なので地図には載せない) |
| 地球科学・GIS | NetCDF-3 | `.nc` `.nc4` `.cdf` (CDF\x01/\x02) | 変数・属性の表と、2 次元以上の変数をフィールドの図 (先頭の次元はスライダー、scale_factor/add_offset/_FillValue を適用)。NetCDF-4 (HDF5) は HDF5 のビューアが取る (HDF5 の行が先) `.nc4` も NetCDF-3 の印のときだけここ (HDF5 の印なら HDF5 の行)。 |
| 地球科学・GIS | GRIB / GRIB2 | `.grib` `.grib2` `.grb` `.grb2` | メッセージの一覧 (要素・面・予報・格子・圧縮方式) と格子のフィールドの図。単純・複合 (5.2/5.3)・PNG・JPEG 2000・IEEE の圧縮。CCSDS (5.42)・GRIB1 の複合は一覧のみ |
| 地球科学・GIS | BUFR | `.bufr` | メッセージと節 (版・センター・種別・時刻・サブセット) と記述子の一覧 (値は復号しない) |
| 地球科学・GIS | 点群 | `.las` `.e57` `.pts` `.ptx` | three.js の点 (最大 60 万点を均等に間引き)。高さ・色・反射強度・分類で色分け。LAS 1.0-1.4 (形式 0-10)・LAZ (`.laz`: laz-perf で間引き展開し、最大 約 120 万点を表示、全点数は情報に)・E57 (圧縮ベクトルの固定幅の項目)・PTS・PTX |
| 地球科学・GIS | OpenStreetMap | `.osm` `.osm.pbf` `.o5m` | GeoMap に道・建物・点 (先頭 5000 本)・件数・主なタグ |
| 地球科学・GIS | MapInfo | `.mif` / `.tab` `.mid` | `.mif` は GeoMap に図形 (経緯度なら地図、他は平面図)。`.tab` は定義 (項目・座標系)、`.mid` は属性の表 |
| 地球科学・GIS | ArcGIS | `.lyrx` `.aprx` | レイヤの木 (データソース・定義クエリ・レンダラと分類の色・縮尺・ラベル)。aprx は zip の CIM JSON の一覧と木 |
| 地球科学・GIS | QGIS | `.qgz` `.qgs` `.qlr` `.qml` | レイヤの木 (ソース・座標系・レンダラの分類と色・ルール・ラベル) とデータソースの表 |
| 地球科学・GIS | 電子海図 | `.000` `.s57` `.s101` / `.bsb` `.kap` | S-57 は GeoMap に点・線・面 (物標の種類つき)。S-101 はレコード数だけ。BSB/KAP はラスタを復号して絵 + 基準点・縮尺・図法 |
| 地球科学・GIS | LandXML | `.landxml` `.xml` (根が LandXML) | GeoMap の平面図に TIN の三角形 (最大 2500 面)・線形 (線・曲線・スパイラル)・区画・CgPoint |
| 地図・軌跡 | FlatGeobuf | `fgb` | 自前の FlatBuffers 読みで地図に + 属性表 |
| 地図・軌跡 | 衛星軌道 | `tle` `3le` `omm` `oem` | TLE/OMM は satellite.js の SGP4 で今から ±1 周回の地上軌跡。OEM は状態ベクトルから地上軌跡 |
| 地図・軌跡 | RINEX / SP3 | `rinex` `rnx` `obs` `nav` `sp3` | ヘッダ + 衛星ごとのエポック数の表、観測局の位置、SP3 は先頭 12 機の地上軌跡。`.obs` `.nav` は中身で判定 |
| 開発 | プロファイル | `cpuprofile` `heapprofile` `pprof` `pb.gz` `folded` `speedscope.json` `perf.data` `jfr` | V8 / pprof のフレームグラフ (icicle、箱のクリックで拡大、検索で強調) と関数ごとの self/total の表。pprof は sample_type を選べる。folded・speedscope・perf.data (callchain 付き。module+offset で出し、シンボルはファイルに無い) も読む。JFR はイベントの種類ごとに 1 つのプロファイル (ExecutionSample は標本数、ObjectAllocationSample は割り当てバイト、JavaMonitorEnter/Wait などは時間)。スタックを持つイベントが無い JFR は、フォレンジックの要約 (ヘッダとイベントの種類ごとの件数) に切り替わる |
| 開発 | カバレッジ | `lcov` `gcov` `jacoco` `info` | ファイルごとの行・関数・分岐の率の表と行ごとの当たり。`.info` は先頭が `TN:` か `SF:` のとき (lcov) |
| 開発 | 試験結果 | `junit` `trx` `tap` | スイート/ケースの木、成功/失敗/スキップの数、失敗のメッセージとスタック。`.tap` は TAP の中身のとき (NC 加工データと共有) |
| 開発 | SBOM / Source Map / API スキーマ / Terraform / イベントログ / バイトコード / ヒープ | `spdx` `cdx.json` `sbom` `js.map` `css.map` `sourcemap` `openapi` `swagger` `asyncapi` `graphql` `gql` `tfstate` `tfplan` `evtx` `evt` `gcda` `gcno` `pyc` `pyo` `luac` `beam` `heapsnapshot` | 部品・依存・ライセンスの表、Source Map の対応表、API の操作と型の表、tfstate のリソース (秘密の値は伏せる)、evtx のレコード、pyc/luac/beam の構造 (pyc 3.11〜3.13 は逆アセンブル)、V8 ヒープのコンストラクタ別件。tfplan は変更ごとの差分 (`+ ~ -`)・出力・変数 (sensitive と秘密らしい名前は伏せる)。gcda は関数ごとのカウンタ数・実行済み・最大回数 (行番号は .gcno が要るので出さない)。`.evt` は旧 Windows イベントログ (`LfLe` のとき) のイベントの表と ID 別の集計 `.gcno` は GCC の注記ファイルの関数・ブロック・弧・行の表 (GCC 12 以降の長さがバイトの形も、それ以前の語の形も)。 |
| 開発 | Perfetto トレース | `pftrace` `perfetto-trace` `perfetto` | トラックとスライスのタイムライン (ホイールで拡大・ドラッグで移動・クリックで詳細)・スライスの集計・カウンタ・パケットの種類。ftrace などは数えるだけ |
| 開発・フォレンジック | クラッシュダンプ | `dmp` `mdmp` (MDMP) / `core` (ELF CORE) | 例外・スレッド・モジュール・ストリームの表 / シグナル・コマンド・マップされたファイル・セグメント。`.dmp` は FM 音源、`.core` はテキストと共有なので頭で判定 |
| 開発・フォレンジック | MSVC PDB | `pdb` (MSF 7.00 の頭だけ) | GUID・Age・モジュール (DBI)・ストリームの表。分子・PalmDoc の `.pdb` は今までどおり |
| 開発・フォレンジック | リンカの map | `map` (テキスト) | MSVC / GNU ld / LLD のセクションと公開シンボルの表 + 元のテキスト。ソースマップの JSON は対象外 |
| 開発・フォレンジック | JVM / Android のバイトコード | `class` `dex` `odex` `vdex` | 定数プール・メソッド・フィールド / クラス・メソッド (コード長)・文字列。逆アセンブルはしない。vdex/odex は中の dex を探す。`.class` は CAFEBABE + 版 45〜99 のとき |
| 開発・フォレンジック | systemd journal / Apple System Log | `journal` `asl` | 時刻・優先度・ユニット・メッセージの表 (行を開くと全フィールド。journal の ZSTD の値は展開、XZ/LZ4 は印のみ)。ASL は時刻・レベル・送信元・ファシリティ・メッセージ |
| 開発・フォレンジック | Windows Prefetch / レジストリ | `pf` `reg` `hive` `hve` `NTUSER.DAT` `UsrClass.dat` | Prefetch はプログラム名・実行回数・最後の実行時刻・触れたファイル・ボリューム (Win10 の MAM 圧縮も展開)。レジストリはキーの表 (行を開くと値)。`.pf` と `.reg` は頭で判定 |
| 開発・フォレンジック | NTFS / EnCase | `$MFT` `mft` / `$J` `usn` / `e01` | ファイルの表 (パス・サイズ・時刻) / 変更の記録の表 / 取得情報・ジオメトリ・ハッシュ・パーティション (MBR/GPT。先頭のチャンクから) |
| 開発・フォレンジック | アプリのパッケージ (アーカイブの一覧の上) | `apk` `aab` `ipa` | アイコン・名前・版・識別子・SDK・権限 (APK は AXML + resources.arsc、AAB は protobuf、IPA は Info.plist。iOS のアイコンは CgBI の PNG でブラウザが描けないため出さない) |
| 脳画像 | NIfTI-1 / NIfTI-2 | `nii` `nii.gz` | 軸位・冠状・矢状の 3 断面を連動カーソルで表示。sform / qform から向きを合わせ、窓調整・カラーマップ・4D の時間送り・ヘッダ情報 |
| 医用ボリューム (NIfTI と同じ 3 断面ビューア) | NRRD / MetaImage | `nrrd` `nhdr` `mha` `mhd` | `.nhdr`/`.mhd` は `data file:` / `ElementDataFile` の兄弟ファイルを読む。NRRD は raw・gzip・ascii・hex (bzip2 は `dataModel/bzip2.ts` で解く)、MetaImage は非圧縮・zlib。向きは space directions / TransformMatrix から |
| 脳画像 | 線維束 | `trk` `tck` | three.js で流線を表示、局所の向きで RGB に色付け。多いときは間引き (スライダーで増減) |
| 医用ボリューム (NIfTI と同じ 3 断面ビューア) | FreeSurfer MGH / MGZ | `mgh` `mgz` | 284 バイトの頭 (大きさ・型・向き) と体積 (gzip は頭が示す所まで展開)。向きは頭の方向余弦と中心から RAS に。FreeSurfer 既定の LIA を向きが無いときに仮定 |
| 脳表 (3D ビューア) | FreeSurfer の面 / 曲率 / 注釈 | `pial` `inflated` `smoothwm` `sphere` `curv` `annot` | 三角形の面を 3D で。同じ場所の `lh.curv`・`thickness`・`sulc` と `../label/lh.aparc.annot` があれば色付けの選択肢に (値の色 / 領域の色)。`curv`・`annot` だけを開いたときは隣の面 (`pial` など、`../surf` も) に載せ、無ければ説明付きのエラー。`annot`・`curv` は先頭で他の形式と分ける |
| 顕微鏡・OCT | Zeiss CZI / Leica LIF / Nikon ND2 / Olympus OIB・OIF / PixInsight XISF / WSI (Aperio SVS・Hamamatsu NDPI・Leica SCN)・Zeiss LSM | `czi` `lif` `nd2` `oib` `oif` `xisf` `svs` `ndpi` `scn` `lsm` `bif` | 範囲指定の読み出しで 1 面ずつ。チャンネルを色付きの層として足し合わせ、チャンネルごとの表示範囲・Z と時間のスライダ・シーン/系列の切り替え・メタ情報。CZI は非圧縮と JPEG (モザイクはタイルを貼る)、LZW・JPEG XR・Zstd は名指しの説明付きエラー。LIF は BytesInc で面を引く。ND2 は v3 (無圧縮・zlib)。OIB は OLE の中の TIFF (`cfb/` の読み手)。OIF は設定の ini と隣の `<名前>.oif.files/` の TIFF の面 (C/Z/T。兄弟のフォルダを読むので 1 ファイルだけでは開けない。`.oif` は FluoView の ini の頭のときだけ)。WSI はピラミッドの段 (JPEG 2000 は非対応。NDPI は未確認)、RGB はそのままの色で。`.scn` は TIFF のときだけ (Godot のシーンと共有)。LSM は Z/T/チャンネル `.bif` (Ventana BIF = BigTIFF。TIFF の頭のときだけ。ピラミッドの階層ごとに見る)。 |
| 眼科 OCT | Topcon FDA / FDS・Heidelberg E2E | `fda` `fds` `e2e` | B スキャンを Z スライダで (16 ビット)、眼底写真を別の系列で。患者名・生年月日は出さない |
| OLE (CFB) の読み手 | — | — | `Specialized/cfb/cfbReader.ts`: ディレクトリ木とストリーム (ミニストリーム込み)。Q7・Q10・Q11 が使う |
| 映像・音楽・合成 | プロジェクトのタイムライン | `prproj` `fcpxml` `fcpxmld` `edl` `ale` `otio` `otioz` `ymmp` `kdenlive` `mlt` `osp` `als` `alc` `adg` `rpp` `dawproject` | 形式ごとのパーサが共通のモデルに直し、横がタイム・縦がトラックのタイムライン (ズーム・クリックで詳細・マーカー・MIDI はピアノロール) と、表 (EDL の行・ALE の列・ymmp の台詞・DAW のデバイスの連なり)・素材の一覧・メタデータ・元のテキストを出す。ALE は clip の記録なので一列に並べて見せる。Premiere は ObjectRef をたどれる範囲でシーケンスを出し、たどれなければ素材と要素の数だけ。`.veg` `.vep` は未対応 |
| 映像・音楽・合成 | Nuke スクリプト | `nk` | スクリプトのノードを Graphviz で図にし (入力は辺・Group は別の図)、ノードを選ぶとパラメータ。ノードの表と元のテキストの切り替え |
| 映像・音楽・合成 | ASC CDL | `cdl` `ccc` | ColorCorrection ごとの Slope / Offset / Power / Saturation の表と、テストカード (グレーのランプ・色相・カラーバー) を補正の前と後で並べた canvas。`.cc` は対象外 |
| 回路・製造 | Gerber / Excellon の単体層 | `gbr` `gtl` `gbl` `gts` `gbs` `gto` `gbo` `gtp` `gbp` `gm1` `gko` `drl` `xln` | gerber-to-svg で 1 層を層の役割の色で描画 (拡大縮小・移動)。`.gbr`・`.gbs` は中身がガーバーのテキストのときだけ |
| 回路・製造 | HP-GL | `hpgl` `plt` `hpg` | PU/PD/PA/PR/CI/AA/AR/EA/ER/LB を canvas に。ペンごとの層 (色・表示切替)・ペンと命令の表。`.plt` は先頭が HP-GL のときだけ (gnuplot と区別) |
| 回路・製造 | NC 加工 | `apt` `cnc` `tap` | APT の GOTO と G-code (G0〜G3・G20/21・G90/91) を上から見た経路に。切削は深さ別 6 色・早送りは破線。`.tap` は G-code らしいときだけ (TAP のテスト報告と区別) |
| 回路・製造 | LTspice | `asc` `asy` `raw` | `.asc` は WIRE/SYMBOL/FLAG/TEXT を描画 (素子はシンボル名の箱)・部品/ネット/指示の表。`.asy` は線・円・弧・ピンを描画。`.raw` は波形 (過渡は実数、AC は dB と位相、バイナリは LTspice の float 混在と ngspice の double を長さで判別、ASCII の Values も)。`asc`/`raw` は先頭を見て取る |
| 回路・製造 | SPICE ネットリスト | `cir` `sp` `spice` `spi` | 素子・ノード・.model・.subckt・解析の表と、素子とノードの接続図 (@viz-js/viz、先頭 250 素子)。`.control` の台本は読み飛ばす |
| 回路・製造 | LEF / DEF | `lef` `def` | LEF はマクロごとの形 (層ごとの色・ピン・障害物)・層/マクロ/サイトの表。DEF はダイ・セル・配線 (層ごと)・ビア・ピンを canvas に、セルの種類・配線層・ネットの表。`.def` は `VERSION`/`DESIGN`/`DIEAREA` のとき (Windows のモジュール定義と区別) |
| 回路・製造 | Liberty / SPEF / SDF | `liberty` `spef` `sdf` | Liberty はセル・動作条件の表と、セルごとのピン・タイミングの弧・遅延表 (index_1 × index_2)。SPEF は寄生の表 (ネットごとの容量・抵抗)。SDF は IOPATH・INTERCONNECT・TIMINGCHECK の遅延表。`.sdf` は `(DELAYFILE` のとき (分子と区別) |
| 回路・製造 | Fritzing | `fzz` `fzpz` `fzp` | `.fzz` はブレッドボード・回路図・基板のビューごとに配線 (実際の位置) と部品 (箱)・部品とネットの表。`.fzpz`/`.fzp` は部品の定義 (コネクタの表) と部品の SVG |
| 回路・製造 | EasyEDA Pro | `epro` `eprj` | zip の中身の一覧・project.json のデバイスの表・レコードの数。`.eprj` は SQLite の表名。図面は描画しない |
| デジタル回路 | ロジックアナライザ | `sr` `sal` | sigrok `.sr` (metadata と logic-N-M) と Saleae `.sal` (digital-N.bin) を VCD にして VCD の波形ビューアで表示。`.sr` は zip の `metadata` があるときだけ |
| RF・高周波 | Touchstone | `s1p` 〜 `s8p` (`s5p` を除く) `snp` | \|S\| dB・位相・群遅延・安定係数のグラフ、スミスチャート (Z = R + jX / VSWR の読み取り)、表 |
| ネットワーク | pcap / pcapng | `pcap` `pcapng` `cap` | Wireshark 風のパケット一覧 (表示フィルタ・プロトコル色)、プロトコルツリーと HEX の相互ハイライト、プロトコル階層・会話の統計 |
| 生体信号 | EDF / EDF+ / BDF | `edf` `bdf` | EEG / ECG / PSG の多チャネル波形。時間窓・振幅倍率・自動スケール、表示フィルタ (HPF / LPF / ノッチ)、EDF+ の注釈、ヘッダ表 |
| 生体信号 (EDF と同じ波形ビューア) | BrainVision / GDF / XDF (LSL) / WFDB / ISHNE | `vhdr` `vmrk` `eeg` `gdf` `xdf` `hea` `atr` `ishne` | BrainVision はどれを開いても 3 つ (ヘッダ・マーカー・データ) を同じフォルダから探す。マーカーは注釈。`.gdf` は先頭 `GDF ` (GUESS のグラフと共有)、`.xdf` は先頭 `XDF:` (X68000 のディスクと共有)、`.atr` は語の並び (Atari のディスクと共有) で判定。WFDB は .hea が指す信号ファイルを読み、同名の .atr を注釈として重ねる |
| 生体信号 (EDF と同じ波形ビューア) | MNE FIF / Neuroscan CNT / Axon ABF / Spike2 SMR / AcqKnowledge / Plexon PLX / NeuroExplorer NEX / EEGLAB SET+FDT / Homer NIRS / SCP-ECG / MFER / WIN | `fif` `cnt` `abf` `smr` `acq` `plx` `nex` `nex5` `set` `fdt` `nirs` `scp` `mfer` `mwf` `win` `win32` | 波形をチャンネルごとに描く。`.nex` は NEXUS の系統樹と共有で、NeuroExplorer の頭 (`NEX1`/`NEX5`) のときだけ。`.set` は MATLAB v5 (圧縮・構造体・セル込み) で、データが `.fdt` にあれば同じフォルダから読む。MAT v7.3 (HDF5) の `.set` と Spike2 64bit の `.smrx` は未対応 |
| 音声 | サウンドバンク | `sf2` `sf3` `sfz` `dls` `gig` `nki` `nkm` `exs` | プリセット/楽器/リージョンの木・サンプル表・サンプルの波形と再生 (ループ点つき)。sf3 の Ogg は decodeAudioData。sfz は兄弟の wav を読む。`.gig` は楽器・領域・次元領域の木で、無圧縮と圧縮 (eWAV) の再生と鍵盤 (ベロシティは等分の次元だけ。エンベロープ・フィルターは反映しない)。`.nki` `.nkm` `.exs` は署名と読める文字列 (サンプルのパス) |
| 音声 | ゲーム・研究の音声 | `brstm` `bfstm` `bcstm` `adx` `hca` `acb` `awb` `wem` `bnk` `sph` `nist` `ircam` `paf` `pvf` `htk` `avr` `sd2` `fsb` | PCM に復号して波形と再生 (BRSTM 系はループ点つき・DSP-ADPCM / PCM8 / PCM16)。`.hca` は CRI HCA を復号 (鍵なし・型 1。型 56 は鍵の欄。可変ビットレートは拒否)。`.wem` の Wwise Vorbis は Ogg Vorbis に組み直して再生。`.acb` `.awb` `.bnk` は中の波形の一覧 (ADX / PCM の wem は再生)。`.htk` の特徴量はヒートマップ。`.bnk` `.acb` `.awb` `.sph` `.avr` `.paf` `.adx` は他の形式と共有で、先頭の印で判定 `.fsb` (FMOD FSB5 / FSB4 の一覧と、PCM (8/16/24/32bit・float)・IMA ADPCM の再生。Vorbis・MPEG ほかは一覧だけ)。 |
| 音声 | インパルス応答 | `ir` `sdir` `ki` | 中身が WAVE / AIFF のとき、波形・Schroeder 減衰曲線・RT60 (T20 / T30 / EDT)・周波数特性 |
| 音声 | 音声学の注釈 | `textgrid` `eaf` `lab` | 層ごとの時間軸表示。同名の音声が隣にあれば波形と再生、再生位置の注釈を強調。`.lab` は `start end label` の行のときだけ取る |
| ゲーム | Godot | `tscn` `tres` `godot` `scn` | シーンはノードの木 (型・プロパティ・instance) と ext_resource / sub_resource / connection の表、`.tres` は [resource] の表、`.godot` (project.godot) は節ごとの表、元のテキストに切り替え。`.scn` (バイナリ) は RSCC (zstd / zlib / gzip / FastLZ) を展開して、ノードの木・ext/sub resource・接続を (`.res` と バイナリの `.tres` も同じ読み手で読めるが、拡張子 `res` は共有なので足していない) |
| ゲーム | タイルマップ | `tmx` `ldtk` | Tiled: 層 (CSV / base64 / gzip / zlib。無限マップ対応) を canvas に描く。タイルセットは同じフォルダの `.tsx` と画像を兄弟ファイルとして読み、無ければ ID ごとの単色。LDtk: レベルを選び IntGrid・Tiles・AutoLayer・Entities を描く (別ファイルの .ldtkl は読まない) |
| ゲーム | Doom WAD・アーカイブ・Godot パック | `wad` `pk3` `vpk` `pck` | WAD はランプの一覧とマップの見取り図・PLAYPAL・パッチ・平面 (Quake / Half-Life の WAD2 / WAD3 は一覧だけ)。`.pk3` は zip の中身、`.vpk` は Valve VPK v1・v2 のディレクトリ、`.pck` は中のファイルの一覧 (暗号化されたディレクトリは一覧なし) と絞り込み |
| ゲーム | Source / Quake | `bsp` `mdl` `vtf` | BSP (Quake 29・Half-Life 30・Source VBSP) は辺を three.js のワイヤーフレームで、エンティティの一覧。Quake 3 (IBSP) は頂点の点群。`.mdl` は先頭が `IDPO` の Quake モデルだけ (Vensim と共有、vensim の行より前で判定)。VTF は主な形式を復号して最大のミップを表示 |
| ゲーム | Valve マテリアル・ROM パッチ・TAS / デモ・仮想マシン | `vmt` `ips` `bps` `ups` `xdelta` `vcdiff` `ppf` `fm2` `bk2` `smv` `vbm` `m64` `lmp` `ovf` `ova` `vmx` `vbox` `vhdx` | VMT は KeyValues の整形。パッチは記録の表・CRC32 (適用はしない)。TAS は 1 番目のコントローラーのボタンの押下を時系列の帯で。`.lmp` は Doom デモのヘッダ。OVF / OVA / VMX / VirtualBox はハード・ディスク・NIC の表、VHDX はヘッダとメタデータだけ |
| ゲーム | Minecraft | `nbt` `schem` `schematic` `litematic` `mca` | NBT の木 (gzip / zlib)。schem・schematic・litematic はブロックを three.js の箱で、色は名前から。`.mca` は 32x32 のチャンクの格子から選び、そのチャンクの NBT の木 |
| ゲーム | ファンタジーコンソール | `p8` `p8.png` `tic` | PICO-8: コード・スプライトシート・マップ・ラベル。`.p8.png` は画像と下位 2bit から取り出したコード (新しい圧縮 pxa も展開) (画像の種類にも入れてあり、サムネイルは画像のまま)。TIC-80: チャンクの一覧・コード・タイルとスプライトのシート・マップ・パレット |
| ゲーム | レトロのディスク・テープ | `d64` `t64` `adf` `st` `msa` `d88` `fdi` `hdm` `dim` `xdf` `atr` | ディレクトリの一覧: C64・Amiga OFS/FFS・Atari ST / MSA / PC-98 / X68000 は FAT12 / Human68k・Atari 8bit は Atari DOS 2。`.xdf` `.atr` は生体信号 (edf) と共有で、ブートセクタの印で判定 |
| ゲーム | Unreal Engine | `uasset` `umap` `uproject` `uplugin` | パッケージ: 概要 (エンジンの版・フラグ)・エディタが埋めたサムネイル (クック済みには無い)・エクスポートとインポートの表・名前の表。プロジェクトとプラグイン: モジュールとプラグインの表 |
| ゲーム | Unity | `unitypackage` `unity3d` `assets` `bundle` `ab` | パッケージ: gzip + tar をストリームで読み、`pathname` と `preview.png` だけ取ってパスの一覧とプレビュー画像 (先頭 192 MiB まで)。UnityFS: ファイルとブロックの一覧 (一覧の圧縮は無圧縮・LZ4・LZMA)。シリアライズ済みファイル: ヘッダ (版・プラットフォーム) |
| ゲーム | RPG ツクール | `rpgmvp` `png_` `rvdata2` `rvdata` `rxdata` `ldb` `lmt` `lmu` | MV の暗号化 PNG: PNG の頭 16 バイトから鍵を求めて復号して表示。VX/VX Ace/XP: Ruby Marshal を折りたたみのツリーで (Table は寸法)。2000/2003: データベースの一覧・マップツリー・マップの下層をタイル番号の色で |
| ゲーム | ノベルゲーム | `xp3` `rpa` `nsa` `sar` `ks` `tjs` `rpy` | アーカイブは索引から名前・大きさ・保護の印の一覧 (取り出さない)。スクリプトはラベル・定義・使用タグの表と元のテキスト |
| ゲーム | ゲーム機の ROM・ディスク | `nds` `3ds` `cci` `cia` `nsp` `xci` `gcm` `wbfs` `rvz` `vb` `a26` `a78` `lnx` `pce` `col` `vec` `rom` | ヘッダの題名・ID・地域・大きさ。DS と 3DS は本物のアイコンと言語別の題名 (暗号化された 3DS はヘッダだけ)。NSP/XCI はファイルの一覧。`.3ds` は 0x100 に `NCSD` があるときだけ (3D Studio と共有)。EmulatorJS のコアがある形式は今までどおりエミュレータ `.a26` (2600)・`.a78` (A78 ヘッダ)・`.lnx` (LYNX ヘッダ)・`.pce`・`.col` (ColecoVision)・`.vec` (Vectrex)・`.rom` (MSX カートリッジ / Amiga Kickstart) は大きさ・ヘッダ・ベクタの概要 (`.a26` `.pce` は頭に印が無いので見ずに取り、違えばエラー表示)。`.jag` は対応しない。 |
| ゲーム | セーブ | `mcr` `mcd` `vmp` `gci` `ps2` `srm` `sram` `sav` | PlayStation / GameCube のメモリーカード: セーブごとの題名と、PS はアイコン・GC はバナー。PS2 のカード: ディレクトリと icon.sys の題名 (アイコンは 3D のため描かない)。電池バックアップ (`.srm` など): 統計と 16 進。`.sav` は SPSS (`$FL`) でないバイナリのときだけ |
| ゲーム | XTrackCAD | `xtc` | 線路の配線図 (直線・曲線は端点と中心から、分岐器は端点を結ぶ線)・要素とレイヤーの表・元のテキスト。`.xtc` は GROMACS と共有 (`#XTrkCad` などの印で判定) |
| 画像 (ブラウザが復号できない形式) | QOI / PCX / SGI / Sun raster / PICT / Amiga IFF / farbfeld / PC-98 系 (MAG・MAKI・Pi) / PFM / DPX / Cineon / Aseprite / Pyxel Edit / Piskel | `qoi` `pcx` `sgi` `rgb` `rgba` `bw` `ras` `sun` `pict` `pct` `iff` `farbfeld` `ff` `mag` `mki` `pi` `pic` `pfm` `dpx` `cin` `ase` `aseprite` `pyxel` `piskel` `ilbm` `lbm` | ブラウザ内で復号し ImageStage に表示 (ドット絵はぼかさず拡大、幅×高さ・形式・色数のバッジ)。`.bw` は先頭 0x01DA (bigWig と共有)、`.ase` は offset 4 の 0xA5E0 (Adobe ASEF と共有) で判別。float / 対数の形式は露出スライダー + トーンマップ。Aseprite / Piskel はフレーム送り。`.q0` `.q4` `.gal` `.edge` は未対応 |
| データ表 | Avro / ORC / dBase・FoxPro / SPSS / SAS / Stata / ARFF / 区切りテキスト | `avro` `orc` `dbf` `sav` `zsav` `por` `sas7bdat` `xpt` `dta` `arff` `tsv` `psv` `ssv` `fwf` `fpt` `dbt` | 列ヘッダに型・変数ラベル、値ラベルと値の切り替え、200 行ずつのページ (先頭 10 万行まで)、全体の行数・列数、ファイル情報。`.sav` は先頭 `$FL2` / `$FL3` を見て SPSS のものだけ取る (ゲームのセーブと共有) ORC は根の struct の直下の列 (boolean・整数・float・string・binary・date・timestamp・decimal、RLE v1/v2、none/zlib/snappy/lz4/zstd。入れ子の列は未復号) `.fpt` `.dbt` (メモファイル単体: ブロックの一覧 = 番号・種類・長さ・先頭の文字。FoxPro / dBase IV / dBase III を見分ける)。 |
| データモデル | tldraw | `tldr` | JSON の records を SVG に (geo・矢印は結び付きで端を決める・文字・付箋・枠・手書き・画像)。v1 の `document.pages` の古い形も同じ画面で。ページの切り替え・拡大縮小。元のテキスト |
| データモデル | UML | `xmi` `uml` `mdj` | XMI 1.x (Umbrello・ArgoUML)・2.x (Eclipse UML2・Papyrus・EA・StarUML)・StarUML の JSON のクラス・属性・操作・継承・実現・関連・依存を Graphviz のクラス図に (パッケージごとに絞れる)。モデルの木。元のテキスト。ファイルの中の配置は使わない。`.uml` は PlantUML と共有なので頭で判定 |
| データモデル | LMDB | `lmdb` (と `data.mdb`) | メタページから B+木をたどり、名前付き DB の一覧とキー・値の表 (オーバーフローページ・テキストか 16 進)。`data.mdb` は LMDB の頭のときだけ (`.mdb` は Access) |
| データモデル | R | `rdata` `rds` `rda` | gzip・bzip2・xz・無圧縮の XDR/native 直列化と ASCII 形式 (版 2・3、ALTREP・バイトコードは読み飛ばす)。data.frame・行列・因子・日付を表に、リスト・環境を木に |
| データモデル | MATLAB | `mat` | Level 5 (`matFile/matV5.ts`) と Level 4 の変数の一覧・数値の表・折れ線か熱地図・文字・cell/struct の木。v7.3 (HDF5) は HDF5 のビューアが先に取る。Unity のマテリアル・テキストは頭で判定して今までどおり |
| データモデル | Power BI | `pbix` `pbit` | `Report/Layout` (UTF-16) と `Report/definition/` の頁と視覚エフェクトの配置を SVG に (種類・題・フィールド)、`.pbit` の DataModelSchema のテーブル・列・メジャー (DAX)・リレーション。`DataModel` (データ本体) は読まない |
| データモデル | Qlik | `qvd` | XML の頭・記号表・ビット詰めの行を読み、フィールドの一覧と表 (必要な行だけ復号) |
| バイナリ JSON | MessagePack / CBOR / BSON / UBJSON | `msgpack` `cbor` `bson` `ubjson` `ubj` `ion` `smile` `flexbuffers` | 折りたためる木と JSON テキストの切り替え (バイト列・日付・大きい整数・タグ付き値はそのまま表示) `.ion` (Amazon Ion: バイナリ・テキスト・注釈・シンボル表・timestamp・decimal。先頭が Ion の版印のときだけ)・`.smile` (共有名・共有文字列)・`.flexbuffers` も木と JSON に。 |
| BI | Tableau | `twb` `twbx` | データソース (接続・フィールド・計算式)・ワークシート・ダッシュボードの一覧 (描画はしない) |
| チェス | PGN / FEN / EPD | `pgn` `fen` `epd` | 局の一覧 → SVG の盤と手順 (SAN を解いて盤を進める・コメントと変化手順は横に表示)。FEN / EPD は 1 行 1 局面 |
| 囲碁 | SGF / NGF / GIB / UGF | `sgf` `ngf` `gib` `ugf` | SVG の碁盤。SGF は本譜を進め石を取る・手数表示・分岐の印。ngf / gib / ugf は本譜のみ |
| 将棋 | KIF / KI2 / CSA / JKF / SFEN / USI | `kif` `ki2` `csa` `jkf` `sfen` `usi` | SVG の将棋盤・持ち駒・成り・手順 (KIF は Shift_JIS を判定、KI2 は右左直上引で駒を特定) |
| 麻雀 | 天鳳 mjlog / 天鳳 JSON / mjai | `mjlog` `tenhou` `mjson` | 局の一覧 → 4 家の手牌・副露・河・リーチ・点数を打牌ごとに。和了結果 (役・点) |
| クロスワード | Across Lite / ipuz / JPZ | `puz` `ipuz` `jpz` | 盤面と鍵 (タテ・ヨコ)、答えの表示切り替え、鍵と盤の相互ハイライト。操作は ←/→ で手順を進める (`preview` スコープ) |
| セキュリティ | PKCS#12 / JKS / BKS | `pfx` `p12` `jks` `keystore` `bks` | 証明書は指紋つきで全部、秘密鍵は種類とサイズだけ。PKCS#12 の PBES2 暗号はパスワード欄でブラウザ内復号 (パスワードは保存・送信しない。復号には secure context が要る)。旧 PBE (3DES / 2DES / RC2-40 / RC2-128 / RC4) もパスワード欄でブラウザ内復号する (自前の SHA-1・DES・RC2・RC4・PKCS#12 の鍵導出で、WebCrypto 不要。平文 HTTP でも動く)。JKS/JCEKS/BKS は無暗号の部分 (別名・日付・証明書) を解く |
| セキュリティ | CRL / PKCS#7 / OCSP | `crl` `p7b` `p7c` `p7s` `p7m` `ocsp` | 失効した番号と日付の表・証明書の束と署名者・OCSP の応答。署名の検証と復号はしない |
| セキュリティ | OpenPGP | `gpg` `pgp` `kbx` と鎧の `asc` | 鍵 (主鍵・副鍵・ユーザー ID・指紋・期限)・署名・暗号文の受取人。復号も検証もしない。`.asc` は ESRI ASCII Grid などと重なるので、先頭が PGP の鎧のときだけ開く |
| セキュリティ | SSH | `ppk` `known_hosts` | 鍵の種類・サイズ・SHA256 指紋 (自前の SHA-256)・コメント。秘密の部分は出さない。ハッシュ化されたホストはそう出す |
| セキュリティ | JWT | `jwt` | ヘッダ・ペイロード・時刻の請求を日時に。署名は検証しない |
| セキュリティ | KeePass / 1Password | `kdbx` `kdb` `1pux` | ヘッダ (版・暗号・KDF とその強さ) だけ。`.1pux` は保管庫の名前と項目の数だけ |
| セキュリティ | VPN | `ovpn` `wg` | 設定の表。鍵のブロックと PrivateKey・PresharedKey は伏せる |
| セキュリティ | ショートカット | `lnk` `desktop` `webloc` | リンク先・引数・作業フォルダ・アイコン・日時・作った機械の名前 |
| セキュリティ | 検知ルール | `yar` `yara` `sigma` `stix` `ioc` | YARA のルール一覧と条件・文字列、Sigma の項目と detection、STIX のオブジェクト表、OpenIOC の指標。元のテキストへの切り替えあり |
| セキュリティ | DNS ゾーン | `zone` | SOA とレコードの表 |
| 通信文 | HTTP キャプチャ | `saz` `chls` `chlsj` `warc` `warc.gz` | 交換の表 (URL で絞り込み)・選んだ 1 件のヘッダと本文 (テキスト・画像だけ表示、HTML はソース、描画しない)。Charles の独自形式 (バイナリの `.chls`) は開かず、JSON か HAR での書き出しを案内する |
| 通信文 | HL7 / CDA / TNEF | `hl7` `cda` `tnef` と `winmail.dat` | HL7 v2 はセグメント・フィールド・成分の木 (主なセグメントとフィールドに説明)、CDA は患者・文書の見出しと各セクションの本文、TNEF は件名・本文・添付の一覧 (保存ボタンつき) |
| 化学・結晶 | VASP (POSCAR / CONTCAR / XDATCAR) / XSF・AXSF / Quantum ESPRESSO 入力 | `vasp` `poscar` `contcar` `xdatcar` `xsf` `axsf` `pw` (と `POSCAR` `CONTCAR` `XDATCAR` のファイル名) | 既存の分子ビューアに追加。格子ベクトルから単位胞の枠線を描き、分率座標を直交座標へ。XDATCAR・AXSF はフレーム送り。`.pw` は ibrav 0/1-9/12/14 と CELL_PARAMETERS・ATOMIC_POSITIONS (alat/bohr/angstrom/crystal) |
| 生命・化学 | SAM / BAM / BAI | `sam` `bam` `bai` | リードの表 (先頭 3000)・参照配列ごとのカバレッジ・フラグ統計と MAPQ・ヘッダ。BAM は BGZF を fflate で展開 (上限 256 MB)。BAI は参照配列ごとのビン数・マップ数 (CRAM は対象外) |
| 生命・化学 | 質量分析 | `mzml` `mzxml` `mgf` | スペクトルの一覧 (MS レベルで絞込)・TIC (クリックで選択)・選んだスペクトルのスティック (プロファイルは線)。配列は base64 + zlib を選択時に復号 |
| 生命・化学 | Bruker NMR 単体 | `fid` `1r` `2rr` (および拡張子なしの `fid` `1r` `2rr`) | FID (実部・虚部)・FFT スペクトル (絶対値/実部)・1r の点列。数値の型は推定 (切替可)。ppm 軸なし (acqus/procs が要る)。2rr は 1 本の点列 |
| 生命・化学 | MD の軌跡 | `dcd` `xtc` `trr` `nc` (Amber) `lammpstrj` | Molecule ビューアにフレームとして (再生ボタン・前後)。位相情報がないので原子は無名の点 (LAMMPS の element 列があれば元素)。xtc の圧縮は xdrfile の移植。`.nc` は `Conventions=AMBER` のとき、`.xtc` は先頭 4 バイトが `00 00 07 cb` のとき (G-code・NetCDF・XTrackCAD と区別) |
| 生命・化学 | 量子化学 | `fchk` `wfn` `wfx` `molden` `out` (Gaussian / ORCA) | Molecule ビューアに構造・エネルギー・Mulliken 電荷・振動数。molden の振動は変位させた構造を 1 モード 1 エントリ、最適化の経路はフレーム。軌道・基底関数・密度は描かない。`.out` は Gaussian / ORCA の印があるときだけ |
| 生命・化学 | SnapGene / Xdna | `dna` `xdna` | 環状/直線のプラスミド地図 (フィーチャの矢印・目盛り・プライマー)・フィーチャ表・配列。`.dna` は SnapGene のパケットヘッダがあるとき。`.sbd` は未対応 |
| 化学・構造式 | ChemDraw CDXML / CDX、Marvin MRV、MDL RXN、SMILES、InChI | `cdxml` `cdx` `mrv` `rxn` `smiles` `smi` `inchi` | 2D の構造式と反応式を SVG で描く (ウェッジ・ハッシュ・波線・矢印・キャプション)。CDXML/CDX/MRV は座標どおり、RXN は反応物 + → 生成物に並べる。SMILES は自前の配置 (環は正多角形・鎖はジグザグ)、複数行は一覧。InChI は式と層の表と、`/c` `/h` から骨格 (結合次数は水素の層から推定)。`.smi` は SAMI 字幕と共有なので中身で判別 |
| 科学データ | SBML / CellML / SED-ML / OMEX / VOTable / HepMC / LHE / SLHA | `sbml` `cellml` `sedml` `omex` `vot` `votable` `hepmc` `lhe` `slha` | 形式ごとに表のビュー切替。SBML は区画・種・パラメータ・反応・規則と、反応ネットワークの図 (Graphviz)。CellML はコンポーネント・変数・方程式・単位と接続の図。SED-ML はモデル・シミュレーション・タスク・出力。OMEX は manifest と中の SBML/CellML/SED-ML。VOTable は TABLEDATA と BINARY/BINARY2 (base64) を表に。HepMC は事象の一覧と粒子表と崩壊の木 (Graphviz)、LHE は init と事象の粒子表、SLHA は BLOCK と DECAY の表 |
| ファームウェア | Intel HEX / S-record / TI-TXT / UF2 | `ihex` `hex` (中身が Intel HEX のとき) `srec` `s19` `s28` `s37` `titxt` `uf2` | アドレス範囲の表と大きさの棒、チェックサム検査、16 進+ASCII のメモリダンプ (仮想化・アドレス指定の移動)、UF2 はブロック表とファミリー名、元のテキスト切り替え |
| FPGA / CPLD | Xilinx bit / Intel SOF・POF / RBF / JEDEC / SVF・XSVF | `bit` `sof` `pof` `rbf` `jed` `svf` `xsvf` | Xilinx .bit のヘッダー (設計・部品・日付・時刻・長さ・同期ワード) と構成データのダンプ、sof/pof はヘッダーの文字列 (構造は非公開)、rbf はサイズとダンプ、JEDEC はヒューズ表の要約・チェックサム検査と幅を選べるヒューズのビットマップ、SVF/XSVF はコマンドの件数と一覧 |
| ハードウェア記述 | CMSIS-SVD / デバイスツリー (DTS・DTSI・DTB) | `svd` `dts` (`/dts-v1/` か `/ {` があるとき) `dtsi` `dtb` | SVD はペリフェラル→レジスタ→フィールドの木 (dim・cluster・derivedFrom 解決)、アドレス・リセット値・アクセスとフィールドのビット配置図。DTS は木 (折りたたみ・絞り込み・#include 一覧)。DTB は FDT を解いて同じ木とソースに戻したテキスト |
| 車載・シミュレーション | DBC / ARXML / A2L / BLF / PEAK TRC / Vector ASC / FMU | `dbc` `arxml` `a2l` `blf` `trc` (`;$FILEVERSION` のとき) `asc` (`date` と `base` の行があるとき) `fmu` | DBC はメッセージ/信号/ノードの表とメッセージのビット配置図、ARXML は名前のある要素の木と PDU・信号・フレームの表、A2L は測定量・調整パラメータ・変換方法の表、BLF/TRC/ASC は CAN フレームの表と ID 別の集計 (同じフォルダの同名 .dbc があれば信号の値に解読)、FMU は modelDescription の変数表・インターフェース・対応プラットフォーム |
| ロボット | URDF / Xacro / SDF / MJCF | `urdf` `xacro` `sdf` (`<sdf` を持つとき) `mjcf` | リンクとジョイントの木 (種類・軸・範囲) と three.js での box/cylinder/sphere/capsule/plane の 3D 表示 (関節はゼロ位置、mesh は名前だけ)。xacro はプロパティだけ置換しマクロは展開しない |
| フライトログ | PX4 ULog / MAVLink tlog | `ulg` `tlog` | ULog はトピック一覧と選んだフィールドの時系列グラフ (複数重ね・拡大・カーソル値)・ログメッセージ・パラメータ・情報、tlog はメッセージ ID ごとの件数と頻度、GLOBAL_POSITION_INT (なければ GPS_RAW_INT) の軌跡グラフと表 |

`.xyz` (分子の座標にも使われる)、`.fit` (FITS にも使われる)、`.s5p` (5 ポートの Touchstone にも使われる) は、この表のビューアでは開きません。それぞれ点群として 3D ビューアで、Garmin FIT として地図で、Synthesizer V のプロジェクトとして歌声合成のビューアで開きます。`.gb` は中身で判別し、GenBank のテキストなら配列ビューア、Game Boy の ROM ならエミュレータで開きます。

---

## アーカイブ・エミュレータ

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| アーカイブ | `zip` `tar` `tar.gz` `tgz` `tar.bz2` `tbz2` `bz2` `7z` `rar` `lzh` `lha` `cab` `ace` `osz` | 展開せずに中身をフォルダ階層でブラウズ。ファイルの行を押すと、その 1 つをサーバーで取り出して、ふつうのファイルと同じプレビューを上に重ねて開く (取り出す大きさの上限 256 MiB を超えるものは開かずに言う。閉じると一覧に戻る。`ace` はサーバーに読み手が無く未対応) |
| 圧縮したファイル・tar | `zst` `xz` `lzma` `lz4` `br` `z` (中身 1 つの一覧)・`tar.zst` `tzst` `tar.xz` `txz` `tar.lzma` `tar.lz4` `tar.br` `tar.z` `taz` | サーバーのパーサ補助 (`archive_stream.rs`) が展開して一覧にする。brotli は `brotli-decompressor`、`.Z` (compress の LZW) は自前の `lzw_z.rs`。読む量は他の圧縮 tar と同じ上限 (展開後 256 MiB)。`.br` は署名が無いので拡張子だけで決める |
| パッケージ | `jar` `war` `ear` `nupkg` `whl` `egg` `vsix` `xpi` `crx` `apk` `aab` `ipa` `msix` `appx` (zip の一覧)・`gem` `crate` (tar の一覧) | 一覧の上に、名前と版を出せるもの (jar の MANIFEST.MF・whl の METADATA・egg の PKG-INFO・nupkg の nuspec・vsix の package.json・xpi/crx の manifest.json・crate の Cargo.toml・deb の control・msix の AppxManifest.xml) を 1 つ取り出して表示。apk・ipa の名前は二進の XML・plist なので出さない。`crx` は CRX の頭を飛ばして zip として読む |
| 古いアーカイブ・パッケージ | `cpio` (newc・crc・odc)・`ar`・`deb` (`control/` と `data/` の下に中身を出す)・`rpm` (payload の cpio。gzip・xz・zstd・bzip2・lzma)・`pax` (tar として) | サーバーのパーサ補助が読む。名前の先頭の `./` は外す |
| Anki | `apkg` `colpkg` | デッキの一覧 (カード数)・ノートタイプと、先頭 500 件のノートを欄ごとにテキストで表示 (HTML のタグは取り除く)。サーバーが zip の中の `collection.anki21b` (zstd)・`collection.anki21`・`collection.anki2` を読む |
| 昔のアーカイブ (Q15) | `shar` `hqx` `arc` `zoo` `arj` `sit` `pak` | 一覧と取り出しをサーバーのパーサ補助が読む (展開は宣言した大きさで止め、CRC を確かめる。方式が読めないエントリは一覧には出て、取り出しは 422)。`shar`: here-document の区切りだけを読む (中のスクリプトは実行しない・`sed 's/^X//'` の接頭辞を外す)。`hqx`: BinHex 4 (6 ビット・RLE・ヘッダと各 fork の CRC)。データ fork が `名前`、リソース fork が `名前.rsrc`。`arc`: 格納・packed・squeezed・crunched (12 ビット LZW)・squashed (13 ビット LZW)。`zoo`: 格納・LZW・LH5。`arj`: 方式 0 から 3 (4 は一覧まで)。`sit`: StuffIt 1.x 形式の方式 0・1・2 (13 以降は一覧まで・5.x は読まない)。`pak`: Quake の PACK。`.arc` `.pak` は先頭の印で見分ける (`archiveSniff/sniff.ts`) |
| 光ディスクのイメージ (Q15) | `iso` `img` `mdf` `nrg` `cdi` | 中の ISO 9660 を一覧と取り出し (Joliet の名前、なければ Rock Ridge の `NM`、なければ ISO の名前)。セクタの置き方 (2048 バイトだけ・2352 バイトの生セクタ・2336 バイト) はボリューム記述子の位置で見分ける。`.iso` `.img` は ISO 9660 のときだけ一覧に開き、画面の「エミュレータで起動する」で今までの起動もできる。ディスクの境界 (複数セッション) とマルチエクステントは読まない UDF だけのディスクと、`.img` に入った FAT・ext・SquashFS などは中身の印で見分けて一覧にする (`sniffArchive`)。ISO 9660 と UDF が両方あるときは、Joliet・Rock Ridge の名前があれば ISO 9660、ふつうの 8.3 の名前だけなら UDF |
| 圧縮ファイル 1 つ (W3c) | `snappy` `lzo` | サーバー (`rag_parse`) が `.zst` `.xz` と同じ道で中身 1 つとして取り出す。`.snappy` は framed (`sNaPpY`、CRC-32C を確かめる)、`.lzo` は lzop (LZO1X、adler32/crc32 を確かめる。複数部分・LZO1X 以外の方式は読まない)。`.sz` は足さない |
| OCI イメージ (W3c) | `oci` | tar として一覧し、`index.json` と manifest から層・設定・manifest の blob を `layers/01-<digest 12 桁>.tar.gz`・`config/…json`・`manifests/…json` の名前に直して見せる (複数イメージは `image1/…`)。層の中身は開かない |
| 圧縮 ISO (W3c) | `cso` | deflate の CISO (align・平文ブロックあり) を展開しながら、中の ISO 9660 (Joliet・Rock Ridge) を `iso` と同じ読み手で木にする。ISO 9660 でなければ FAT/ext などをディスクとして探す。ZISO (LZ4) は読まない (エラー)。ゲーム機 ROM の概要の行は持たない |
| 光ディスクの目録 (W3c) | `mds` `ccd` | 本体は隣の `.mdf`/`.img` (サーバーは 1 つのファイルしか受け取らない) なので、目録に書かれたセッション・トラック・モード・セクタの大きさ・本体のファイル名を `mds-info.txt` / `ccd-info.txt` の 1 つのテキストにする |
| フロッピーのイメージ (W3c) | `dsk` `woz` | サーバーが頭と中身で見分ける。Apple II: 35/40 トラックの `.dsk` と WOZ1/WOZ2 の DOS 3.3 と ProDOS。Amstrad CPC/Spectrum +3 の標準と EXTENDED の `.dsk` (CP/M ディレクトリ)。MSX/PC の FAT12。ほかの機種の `.dsk`、コピー防止などで目録が読めない `.woz` は理由付きのエラー |
| 自己解凍の StuffIt (W3c) | `sea` | プログラムの後ろの StuffIt (1.x の `rLau` の印か StuffIt 5 の印、頭から 128 MiB まで探す) を `.sit` の読み手で。`.sitx` は形式が非公開で足さない |
| ファイルシステムのイメージ (S1a) | `squashfs` `sqsh` `snap` `appimage` `cramfs` `romfs` `ext2` `ext3` `ext4` `fat` `fat12` `fat16` `fat32` `exfat` `udf` `jffs2` `chd` | サーバー (`rag_parse`) がアーカイブとして一覧にし、中のファイルを取り出す。SquashFS v4 (gzip・lzma・lzo・xz・lz4・zstd。AppImage は ELF の後ろの SquashFS)、cramfs (リトルとビッグエンディアン)、romfs、ext2/3/4 (extents・間接ブロック。インラインデータ・メタブロックグループ・圧縮・暗号化は読まない)、FAT12/16/32 (長い名前) と exFAT、UDF (2.0x まで。仮想・メタデータの区画は読まない)、JFFS2 (none・zlib・rtime・lzo。lzma と rubin は読まない)、CHD v5 (CD: zlib・lzma・zstd の `cdzl`・`cdlz`・`cdzs` から ISO 9660 の木。FLAC の `cdfl`・Huffman・親付き・v1〜4 は読まない。ハードディスクと音楽 CD は頭の情報のテキスト 1 つ) |
| ディスクのイメージ (S1d) | `hfs` `dmg` `sparseimage` `apfs` `ntfs` `wim` `esd` `swm` | サーバーが一覧と取り出しをする (区画表は GPT・Apple の区画図・MBR。ボリュームが複数なら名前に印を付け、WIM の像が複数なら `N 名前/`)。ESD と solid の WIM・NTFS の WOF・DMG とディスクの中の FAT と ext も読む。暗号化と dedup は理由を出して断る |
| Windows Installer | `msi` | OLE 複合ファイルの `File` 表を `Component`・`Directory` の木と合わせて一覧し、中に埋め込んだ CAB (MSZIP・LZX) から取り出す。外の CAB と Quantum は取り出せない (一覧だけ) |
| macOS のインストーラ | `pkg` `xar` | xar の目次 (zlib の XML) を一覧し、`Payload` と `Scripts` は cpio (gzip・bzip2・xz・pbzx) を `…/Payload/…` の下に出す |
| メールのアーカイブ | `pst` `ost` `olm` | サーバーがフォルダの木とメッセージの表 (件名・差出人・日付・本文の先頭 1,500 字・添付の名前と大きさ) を JSON で返す。先頭 2,000 通まで。本文はテキストだけ (HTML は文字に直す)。PST は Unicode 形式 (版 23) と「permute」の暗号まで (ANSI 形式・4 KiB ページ・鍵の暗号は 422)。OLM は zip の中の XML |
| Zarr | `*.zarr` (フォルダ) | エクスプローラ・共有でこの名前のフォルダを開くと、中に入らずプレビューが開く (「フォルダとして開く」で中に入れる)。グループと配列の木・形・チャンク・型・圧縮・属性と、最初のチャンクの値 (最小・最大・平均・2 次元以上は最初の面の図)。値を読むのは無圧縮・gzip・zlib のチャンクだけで、blosc・zstd などは名前だけ出す。v2 (`.zgroup` `.zarray` `.zattrs`) と v3 (`zarr.json`)。フォルダの中は、フォルダの `relative` の経路と子の一覧 (共有では共有の `children`) で読むので、共有が見せている範囲より広くは読まない。木は 300 件・深さ 6 まで |
| 折りたたみのフォルダの形式 (S1c・S1e の共通) | `ufo` `mff` `dsym` `sparsebundle` `logarchive` `dra` `gdb` `leveldb` `rocksdb` `d` | `Viewers/folderFormats.ts` の `FOLDER_FORMAT_KINDS` に挙げた kind の名前のフォルダは、エクスプローラ・共有で中に入らずプレビューが開く (`isFolderFormatName`。「フォルダとして開く」で中に入る)。ビューアは `useFolderReader` (`files/:uuid/relative` とフォルダの一覧) で読むので、共有が見せている範囲より広くは読まない。Registry の行は `folderOnly: true` で、`chooseViewer` の `isFolder` がフォルダのときだけ取る。同じ名前のファイル (`x.d` は D のソース、`x.gdb` は GDB のスクリプト) は今までの行に落ちる |
| UFO | `*.ufo` (フォルダ) | 既定レイヤのグリフの一覧 (先頭 240・コンポーネントは適用)。フォントの情報 |
| EGI MFF | `*.mff` (フォルダ) | 脳波を生体信号 (EDF) のビューアで開く。`signal1.bin`・`signal2.bin` の float32 のブロック、`sensorLayout` の名前、`info.xml` の開始時刻。イベントとエポックは読まない |
| sparsebundle・logarchive・dSYM | `*.sparsebundle` `*.logarchive` `*.dSYM` (フォルダ) | sparsebundle は `Info.plist` (大きさ・バンドの大きさ)・バンドの数と大きさ・Time Machine の機械の id (中のファイルシステムは載せないと読めない)。logarchive は `Info.plist`・`tracev3` の大きさと書き込み時刻の幅・最大のストリームのチャンク構成 (種類と大きさ。タグ名は未検証で 16 進を併記、中身は復号しない)。dSYM は `Info.plist`・Mach-O のスライス (fat も)・UUID・セクション・シンボル表の先頭 (DWARF は復号しない) |
| DaVinci Resolve のアーカイブ | `*.dra` (フォルダ) | 中の `.drp` を `.drp` のファイルと同じに説明し、フォルダの一覧を付ける |
| OpenFOAM | `.foam` | ケースの空のマーカー (ParaView の)。まわりのケースのフォルダを読み、`constant/polyMesh` の境界パッチを 3D の線で (ASCII とバイナリの points・faces)、`system/controlDict` の表、時間のフォルダとその場。セルの値は読まない |
| File Geodatabase | `*.gdb` (フォルダ) | `a00000001.gdbtable` のカタログから表の名前を取り、`.gdbtable`/`.gdbtablx` の行 (null のビットマップ・可変長整数の文字列・差分の幾何) を読む。形のある層 (点・多点・線・穴つきの面) は地図 (度・Web メルカトル・UTM・JGD の平面直角) か、それ以外の座標系は平面図に。曲線は弦で描く。Z/M・multipatch・ラスタ・疎な行の索引は読まない |
| LevelDB・RocksDB | `*.leveldb` `*.rocksdb` (フォルダ) | キーごとの最新の書き込み (`*.ldb`/`*.sst` と先行書き込みログ `*.log`。削除は除く)、MANIFEST の生きているファイル (LevelDB)、Snappy のブロックをブラウザで展開。zlib/LZ4/Zstd のブロックと RocksDB のハッシュ索引のブロックは名前だけ出す。Chrome の Local Storage の値 (UTF-16/Latin-1 の接頭辞) はテキストで |
| Agilent MassHunter | `*.d` (フォルダ) | `AcqData/` の XML (Contents・Devices・MSTS・sample_info)・ファイル一覧と、`MSScan.bin` の大きさと走査番号が `MSScan.xsd` の記録に合うときの全イオンクロマトグラム (合わなければ注記)。スペクトル (`MSPeak.bin`) は読まない。Bruker の `.d`・ChemStation の `.D` はファイル一覧だけ |
| MIRAX・Hamamatsu | `.mrxs` `.vms` | 隣のファイルにある画像を顕微鏡のビューアで。`.mrxs` は `Slidedat.ini` と `Index.dat` のタイルから、タイルが 160 枚までの拡大段をブラウザで貼り合わせ (重なりは混ぜない)、サムネイル・プレビュー・バーコード。`.vms` は地図の JPEG (2048 px 以下に復号) とマクロの画像、本画像の大きさは JPEG の頭から (本画像は復号しない) |
| コミック | `cbz` `cbr` `cb7` `cbt` | ページ送りのコミックビューア。見開き表示、右→左/左→右の読み方向切替、サムネイル一覧、ページの先読み |
| Flash | `swf` | Ruffle (WebAssembly) で再生 |
| ゲーム ROM | `nes` `sfc` `smc` `gb` `gbc` `gba` `n64` `z64` `gen` `smd` `sms` `gg` `ws` `wsc` `ngp` `ngpc` `pbp` | EmulatorJS によるブラウザ内実行。ゲームパッド対応。zip の中のゲーム機の ROM は自動で判別する。アーケード (MAME) としての起動はサイドバーのメニューから |
| ディスクイメージ | `img` `iso` `vhd` `vmdk` `vdi` `qcow2` | v86 (x86 エミュレータ) で OS をブラウザ内で起動 (ISO は CD-ROM として、フロッピーイメージは FDA として)。起動できるのは raw だけ。先頭を見て、可変長 VHD・VHDX・VMDK・VDI・qcow は起動せずに形式名と `qemu-img convert -O raw` を表示する |

---

## 電子書籍・地図・作図・フォントなど

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| 電子書籍 | `epub` | 目次 (nav / NCX) 付きの読書ビュー、章送り |
| 電子書籍 (その他) | `mobi` `azw` `azw3` `fb2` `fbz` `fb2.zip` | foliate-js によるページ送りの読書ビュー |
| DjVu | `djvu` `djv` | djvu.js による文書ビューア |
| Excalidraw | `excalidraw` | 図を読み取り専用で表示 |
| GPS / 地図 | `gpx` `kml` `kmz` `geojson` `topojson` `shp` `fit` | 地図上にトラック・ルート・ウェイポイント・ポリゴンを描画 (地図タイルは外部のサービス)。Shapefile は GeoJSON に変換、Garmin FIT はアクティビティのトラックを表示 |
| Torrent | `torrent` | WebTorrent によるブラウザ内ダウンロード/シード、進捗・速度表示 |
| Scratch | `sb` `sb2` `sb3` | 公式の Scratch 3 エディタ (scratch-gui) を埋め込み、プロジェクトの実行・編集・`.sb3` への保存 |
| draw.io | `drawio` | diagrams.net (外部のサービス) の埋め込みで表示・編集・保存 (共有リンクでは読み取り専用) |
| フォント | `woff` `woff2` `otf` `ttf` `ttc` `fon` | 英数字・記号・ひらがなのサンプルと、サイズ別 (12〜48 px) のサンプルを表示 |
| ショートカット | `url` | リンク先の表示と外部オープン |
| トレース | `traceevents` | トレースイベント (Chrome の trace JSON) の先頭 100 件を、時刻順のフローで表示 |
| GEDCOM | `.ged` `.gedcom` `.gedx` | 人物の一覧と検索・詳細 (出来事の日付と場所・出典・メモ・家族)・選んだ人の祖先と子孫の家系図 (SVG)。UTF-8/UTF-16/ANSEL (主要な文字)/Shift_JIS。`.gedx` は zip 内の XML (GEDCOM X) |
| OuDia | `.oud` `.oud2` | 駅・列車種別・ダイヤごとの下り/上りの時刻表 (30 本ずつのページ)、ダイヤグラム (横が時刻・縦が駅、種別ごとにファイルの線の色・線種・太さ)。oud は Shift_JIS、oud2 は UTF-8 |
| 刺繍 | `.dst` `.exp` `.jef` `.sew` `.xxx` `.pes` `.pec` `.vp3` `.hus` `.vip` `.shv` | 針目を糸の色で canvas に描く、縫い進みのスライダー、針数・色替え・ジャンプ・糸切り・寸法。`.hus` `.vip` (Husqvarna Viking) は 3 本の LZH 圧縮ストリーム (VIP は色表を鍵で戻す) `.shv` (Husqvarna Viking。色は 43 色の糸の表)。`.csd` は対応しない。 |
| レシピ | `.cook` `.mmf` `.mx2` `.recipe` | 材料 (倍率で量が変わる)・手順・道具・メタデータ。`.mmf` は Meal-Master と読めるときだけ、`.recipe` は schema.org Recipe の JSON だけ |
| 会計 | `.ofx` `.qfx` `.qif` `.mt940` `.camt` `.beancount` `.gnucash` | 取引の表 (日付・相手・摘要・金額・残高)、残高の推移の折れ線、月ごとの入出金 |
| 旧予定表・LDIF | `.vcs` `.vnt` `.cal` `.ldif` | vCalendar 1.0 の予定・ToDo・メモ (quoted-printable と文字コードを解く)。LDIF は DN の木と属性の表。`.cal` は頭が `BEGIN:VCALENDAR` のときだけ (vCalendar 1.0/2.0 の予定・ToDo)。 |
| 折り紙 | `.fold` `.cp` | 展開図を山 (赤)・谷 (青の破線)・境界で SVG に。FOLD は複数フレームの切り替え。`.cp` は折り線の行と読めるときだけ |
| 編み図 | `.oxs` | 格子と糸色、記号、凡例 (糸ごとの針数)、バックステッチ |
| Windows Metafile | `.wmf` `.emf` `.emz` | レコードを canvas 2D に再生 (線・多角形・曲線・文字・ペン/ブラシ・ウィンドウ/ビューポートと世界変換・パス・クリップ・DIB)。描けないレコードと EMF+ のレコードは数を出す |
| カラーパレット | `.aco` `.gpl` `.act` `.ase` (ASEF) `.pal` (RIFF/JASC) | 色見本の格子・表・名前・HEX/RGB/CMYK/Lab・コピー |
| ICC プロファイル | `.icc` `.icm` | ヘッダ・タグ表・CIE xy 上の原色の三角形・トーンカーブ |
| 3D ステレオ画像 | `.mpo` `.jps` `.pns` | 左右並べ・交差法・赤青アナグリフ・片目・入れ替え |
| Live / Motion Photo | `.livp` `.mvimg` | 静止画と動画の切り替え (HEIC はブラウザ次第) |
| NES タイル | `.chr` `.nam` `.pal` (192/1536 B) | タイルシート (パレット切替)・ネームテーブル (隣の .chr/.pal で描く)・システムパレット |
| 3D LUT | `.cube` (LUT_*_SIZE) `.3dl` `.csp` `.look` | 色相環とランプに当てた前後・グレー軸の曲線 |
| 光造形スライス | `.sl1` `.sl1s` `.ctb` `.cbddlp` `.bgcode` `.goo` `.pwmo` `.pwmx` `.pwms` `.pwma` `.pwmb` | 層スライダー (RLE 復号)・プレビュー・設定。bgcode はサムネイルとメタデータ (G-code 本体は描かない)。`.goo` (Elegoo/Anycubic) は 2 枚のプレビューとヘッダ。`.ctb` は暗号鍵がヘッダにある v3 以降も復号 (AES の 0x12fd0107 は情報だけ)。Anycubic `.pwm*` は版 1〜518 の層 (pw0)。pws 形式の層は情報のみ |
| ChordPro | `.chordpro` `.cho` `.crd` `.pro` | 歌詞の上にコードを載せた整形表示、{title} {key} {comment} {start_of_chorus} などの指示、移調 (半音ずつ、シャープ/フラット切替)、元のテキスト `.pro` は `{title:` などの指令か `[Am]` の和音の行が 2 つ以上のときだけ (Qt・Prolog・IDL の `.pro` はテキスト)。 |
| 音ゲー譜面 | `.bms` `.bme` `.bml` `.pms` `.bmson` `.sm` `.ssc` `.tja` `.sus` `.usc` `.chart` | レーンにノーツを描いた譜面 (縦スクロール。TJA は横の太鼓の譜面)。譜面 (難易度) の選択、ノーツ数・ロング・地雷・BPM 変化・長さ、ヘッダの表。音は鳴らさない。`.sm` `.sus` `.usc` `.chart` は先頭で判定。BMS の `#RANDOM`/`#IF`/`#ELSEIF`/`#ELSE`/`#ENDIF` の入れ子を扱い、分岐の目 (1..n) を選べる |
| 楽譜の表 | `.krn` `.mml` | Humdrum kern は spine を列にした格子、MML はチャンネルごとの表。どちらも音符をピアノロールにする (楽譜の描画はしない) |
| CD+G | `.cdg` | 24 バイトのパケットを解いた 300x216 の画面を 300 パケット/秒で再生。同名の .mp3 .ogg .wav .flac .m4a .opus が兄弟にあれば同時に再生 |
| 字幕 | `.scc` `.mcc` `.ttml` `.dfxp` `.smi` `.sbv` `.sub` `.idx` `.sup` `.kar` | テキストの字幕は SRT にして既存の字幕ビューアで表示。`.kar` は歌詞を時刻つきで並べる。`.idx` は時刻と位置の表、`.sup` (PGS) は画像の字幕を時刻ごとに描く。`.smi` `.sub` `.idx` `.sup` は先頭で判定 |
| ネットワークグラフ | `.graphml` `.gexf` `.gml` `.gdf` `.paj` `.pajek` `.cys` `.cyjs` `.yed` | canvas にノードと辺。ファイルの座標・色 (yEd の y:ShapeNode、GEXF の viz、GML graphics、GDF、Cytoscape.js の position) があれば使い、無ければ力学的配置 (5000 ノード超は円形)。パン・ズーム・ノード選択 (属性・隣接)・検索・次数順の表・元のテキスト。`.gml` / `.gdf` は先頭 (`graph [` / `nodedef>`) の sniff。`.cys` は zip 内の XGMML / CX |
| GNOME Dia | `.dia` | gzip / 素の XML から SVG。Standard の箱・楕円・線・折れ線・多角形・文字、Flowchart、UML クラスと UML の線。ほかのオブジェクトは座標があれば箱 |
| WaveDrom | `.wavedrom` `.wd` | JSON5 のタイミング図と `{reg: [...]}` のビットフィールド図を SVG に (p n P N h l 0 1 x z = 2-9 u d | . 、data、group、node/edge、head/foot の tick と text、hscale) |
| Ditaa | `.ditaa` | ASCII の箱 (`+` `/` `\` の角、`cRED` 等の色タグ)・線 (`-` `=` `|` `:`)・矢印 (`<` `>` `^` `v`)・文字を SVG に |
| Lottie | `.lottie` `.tgs`、`.json` (頭に `v` `fr` `layers` などがあるとき) | 再生・一時停止・コマのスライダー・繰り返し・速度。パネルに大きさ・fps・コマ数・長さ・レイヤー数。`.lottie` (dotLottie の zip) は中の画像を埋め込み、複数のアニメーションは選べる。`lottie_light` (式のエンジン無し) なので式を使うアニメーションは式なしで動く `.tgs` (Telegram のステッカー = gzip した Lottie。gzip の頭で展開、展開後 128 MiB まで)。 |
| Rive | `.riv` | Rive のランタイム (WASM は /libs/rive/) で再生。アートボード・ステートマシン (入力の名前つき)・アニメーションの一覧と切り替え、再生・一時停止 |
| SVGA | `.svga` | SVGA 2.x (zlib の protobuf) と 1.x (zip の movie.spec) を自前で読み、公式のプレイヤーの写し (public/libs/svga。eval を使う 2 か所を直した。理由は README) で描く。再生・一時停止・コマのスライダー・繰り返し。音声は鳴らさない |
| Guitar Pro | `.gp3` `.gp4` `.gp5` `.gpx` `.gp` `.gp7` `.gp8` | alphaTab (public/libs/alphatab) で楽譜とタブ譜。標準 / タブ譜のみ / 五線譜のみ、トラックの選択、再生 (SoundFont: Sonivox)・位置・繰り返し・速度。`.gpx` は先頭 BCFZ/BCFS のときだけ (GPS Exchange と共有)。Power Tab `.ptb` と TuxGuitar `.tg` は alphaTab に読み手が無いので対応しない `.gp7` `.gp8` も (alphaTab は拡張子でなく中身で読む)。 |
| DuckDB | `.duckdb` `.ddb` | DuckDB-Wasm (public/libs/duckdb/、git に入らない付きもの) で読み取り専用に開く。表・ビューの一覧、100 行ずつのページ、SQL の入力欄 (結果は先頭 1000 行)。`ATTACH ... (READ_ONLY)` のあとで外部アクセスを切り、`INSTALL` で始まる文は入口で拒む。付きものが無いサーバーでは「この形式の部品がこのサーバーに入っていません」。256 MiB まで `.ddb` も (offset 8 の `DUCK` のときだけ)。 |
| Apache Arrow・Feather | `.arrow` `.arrows` `.feather` `.ipc` | `tableFromIPC` で読み、列の型つきの表をページで。辞書・入れ子・decimal・日時を文字にする。Feather v1 と圧縮した Arrow は読めない。256 MiB まで `.ipc` も (`ARROW1` か IPC ストリームの頭のときだけ)。 |
| Access | `.mdb` `.accdb` `.eap` `.eapx` | mdb-reader (Jet 3/4・ACE)。表の一覧 (システム表は別の見出し)・先頭からのページ。パスワード付きは入力欄。`.mdb` `.eap` は先頭の `Standard Jet DB` / `Standard ACE DB` のときだけ (Mono のデバッグ記号と共有) `.eapx` も (Jet/ACE の頭のときだけ)。 |
| Vega・Vega-Lite | `.vl.json` `.vg.json` `.vega` `.vegalite`、`.json` (先頭の `$schema` が vega.github.io のとき) | vega + vega-interpreter (式を文字列から作らない) で SVG に描き、サニタイズして表示。仕様 (JSON) への切り替え。データの URL は読まない (一覧を注意書きに出す)。CSV/TSV の埋め込みデータは自前の読み手で読む |
| CERN ROOT | `.root` | jsroot の `io` でキーの木、ヒストグラム・プロファイル・グラフ・キャンバスを `draw` で。TTree はブランチの一覧 (描かない)。数式だけの関数 (TF1) は描かない。3D は描かない。128 MiB までは丸ごと、それ以上は Range で読む |
| PMTiles・MBTiles・MVT | `.pmtiles` `.mbtiles` `.mvt` `.pbf` | GeoMap にタイルの層として (ラスタ・ベクタ)。MVT 1 枚はファイル名 z-x-y から位置を決める。ベクタータイルは層の表付き。`.pbf` `.mvt` はベクタータイルの頭のときだけ (OSM の `.pbf` は今までの行) |
| GeoTIFF | `.tif` `.tiff` `.geotiff` `.cog` (GeoKey あり) | GeoMap に重ねる (4326/3857/UTM/日本の平面直角)。それ以外の座標系は情報だけ。GeoKey が無い TIFF は画像のまま。最初の IFD が先頭 64 KiB に入るときだけ検出 `.geotiff` `.cog` も同じ判定 (GeoKey の無いものはテキスト/16 進)。 |
| GeoPackage | `.gpkg` | 層の一覧と地物を GeoMap に (ラスタータイル表は一覧のみ) |
| IFC・3DM | `.ifc` `.3dm` `.ifczip` | 3D (Cad3dPreview): 空間の木 / レイヤの表示切替。3DM は unsafe-eval を許す worker で読む (STEP と同じ形。`/assets/rhino3dm.worker-*` の応答だけ) `.ifczip` は zip の中の最初の `.ifc`。`.ifcxml` は対応しない (web-ifc は STEP しか読めない)。 |
| Typst | `.typ` | ブラウザの中で組版して SVG の頁にする (worker・フォントは public/libs/typst/fonts、日本語と絵文字は Noto を文書に漢字・絵文字があるときだけ読む。`@preview/` のパッケージは取れない)。文書/ソースの切り替え、頁数付き。worker は unsafe-eval を許す (STEP と同じ形。`/assets/typstRender.worker-*`) |
| HWP | `.hwp` (旧い 5.x) | 本文と表を読む (版面・図・描画オブジェクトは出さない、HWPX は別) |
| CHM | `.chm` | 目次と頁。LZX を自前で解く。頁は DOMPurify で洗い、画像は blob にし、内部リンクは中で辿る。128 MiB まで |
| D2 | `.d2` | 図にする (dagre/ELK の切り替え)。SVG は `<img>` で見せる |
| HDF5 系 | `.h5` `.hd5` `.hdf5` `.nwb` `.snirf` `.h5ad` `.loom` `.fast5` `.cgns` `.ims`、および `.nc` `.nc4` (NetCDF-4)・`.mat` (MATLAB v7.3)・`.set` (EEGLAB v7.3) | 木・属性・形式ごとの要約・データの線/波形/ヒートマップ/表。128 MiB まで。deflate に加え LZF・Blosc 1・LZ4・Zstd・bzip2・Bitshuffle・VBZ を解く (layout v5・拡張配列/B 木 v2 の索引・Blosc2・Snappy は読めない旨を出す)。順序は edf・netron・data-model・molecule-sim・earthSci より前。`.nc` `.mat` `.set` `.h5` `.hdf5` `.hd5` は先頭 64 KiB の HDF5 署名 (512・1024… の位置も) のときだけ、Keras の `.h5` は Netron のまま `.nc4` は HDF5 の印なら HDF5 の木、NetCDF-3 の印なら地球科学の変数一覧。 |
| MCAP・POD5 | `.mcap` `.pod5` | 概要とトピック/リードの表 (zstd は fzstd、POD5 は Arrow) |

![GPX表示](./assets/GPX.png)

---

### 小さな形式 (W3b)

| 形式 | 拡張子 | 機能 |
| --- | --- | --- |
| 脚本 (W3b) | `.fountain` `.fdx` `.celtx` | 柱・ト書き・人物・セリフを脚本の組みで表示。人物ごとのセリフ数と語数・場の一覧・元のテキスト (Fountain はテキスト、FDX は XML、Celtx は zip の中の HTML) |
| Twine (W3b) | `.tw` `.twee` | パッセージの一覧 (タグ・語数・出入りのリンク数)・本文・Graphviz の分岐の図 (開始は緑、到達できないものは琥珀の破線、リンク切れは赤の破線) |
| 複式簿記 (W3b) | `.ledger` `.hledger` | 取引の表 (仕訳を開く)・勘定の木と残高・月ごとの収入と費用の棒。省いた金額は貸借から補う |
| IDL (W3b) | `.proto` `.thrift` `.fbs` `.avsc` | message/struct/table/record・enum・service の木とフィールドの表 (番号・型・修飾)・元のテキスト |
| Protocol Buffers のバイナリ (W3b) | `.binpb` | スキーマなしで (番号・ワイヤ型・値) の木、入れ子・文字列・数列は推定。protoscope 風のテキストも出す |
| Minecraft のパック (W3b) | `.mcpack` `.mcaddon` `.mcworld` | manifest.json (名前・版・モジュール・依存・作者)・pack_icon・level.dat (Java と Bedrock) の木・zip の中身 |
| Unix sc の表 (W3b) | `.sc` (頭が sc の命令のときだけ。Scala・SuperCollider と共有) | `let`/`label`/`leftstring`/`rightstring`/`format` から表を組み、四則・比較・`?:`・`@sum` ほかの式を計算 |
| Seamly2D / Valentina (W3b) | `.val` `.vit` | 型紙の点・線・三次ベジェを 2D の図に (採寸の値は右の欄に入れる)、点・増分の表。`.vit` は採寸の表 |
| JBIG2 (W3b) | `.jb2` `.jbig2` | 各頁を JBIG2 画像のままの PDF に包み、ブラウザの PDF ビューアで表示 (復号はビューア任せ)。頁とセグメントの表・PDF の保存。モバイルは PDF の保存だけ |

## プレビューに付属する共通機能

- サムネイル / 低解像度プレビュー — サーバーが WebP サムネイルと派生プレビュー (画像: WebP、動画: WebM) を自動生成します。一覧とプレビューはまず軽量版を表示し、必要に応じてオリジナルを読み込みます
- AI 要約 — サイドバーにファイルの AI 生成要約を表示
- AI チャット — プレビュー画面から、そのファイルについて AI に質問できます
- 共有 — ファイル/フォルダごとに共有リンクを発行 (パスワード・有効期限。フォルダでは書き込み可否・フォトギャラリーモードも)。共有ページでも同じプレビューが動作します → 詳細は [sharing.md](sharing.md)
- 画像の高解像度化 (アップスケール) — `jpg` `png` `webp` `heic` などを Real-ESRGAN で処理 (モデル選択可)
- メディア変換 — ffmpeg による動画/音声の形式変換 (複数ファイルの一括変換対応)
- Web 公開 — `html` `htm` のファイルとフォルダを Web ページとして公開 → [sharing.md](sharing.md#web-公開-pages)
- ダウンロード — 全ビューアのヘッダーからダウンロード可能。共有側では選択ファイルの ZIP 一括ダウンロードに対応
- ナビゲーション — 矢印キー / モバイルのスワイプで前後のファイルへ移動。未保存の編集がある場合は確認を出します
| Altium Designer | `.schdoc` | OLE (ASCII 版も) の回路図を SVG で (線・部品・ピン・ラベル・電源・ポート・シートシンボル)、部品表・ネット表 |
| Altium Designer | `.pcbdoc` | OLE (ASCII 版も) の基板外形・配線 (表裏・シルク)・ビア・部品の位置を SVG で、部品・ネット・ルール・層の表 |
| Altium Designer | `.prjpcb` `.intlib` | プロジェクトの INI の文書表。統合ライブラリの部品一覧 (LibCrossRef) と中身 |
| PLC ラダー | `.l5x` `.l5k` `.plcopen` | Rockwell の RLL のラング (L5X は XML、L5K はテキスト) を分岐つきのラダー図に、PLCopen XML の LD・FBD を位置のとおりに。ルーチン・タグ・POU・変数の表 |
| Simulink | `.slx` `.mdl` | ブロック線図を位置どおり SVG で (サブシステムごとに 1 枚、SLX・古い MDL・R2021b 以降のテキスト MDL)。ブロックの表 |
| Modelica | `.mo` | クラスの木 (種類・説明・継承)、コンポーネント、方程式の表 (gettext の `.mo` は対象外) |
| ロボットのプログラム | `.jbi` `.src` `.mod` `.ls` | 命令の一覧と教示点の表、直交座標の点があれば軌跡を XY・XZ の図で (Yaskawa INFORM・KUKA KRL・ABB RAPID・FANUC TP) |
| ROS bag | `.bag` | ROS 1 (形式 2.0) の索引だけを読み、トピック・型・件数・頻度・時間幅・メッセージの定義 (チャンクは読まない) |
| XTCE | `.xtce` `.ccsds` | パラメータ・型・パケットのコンテナ・コマンドの表 (`.ccsds` は根が SpaceSystem のときだけ) |
| オシロスコープ | `.isf` `.trc` `.bin` `.wfm` | Tektronix ISF・LeCroy `.trc`・Keysight/Agilent `.bin` の波形を SignalPlot の折れ線で (`.trc` は CAN・OpenSim、`.bin` は ROM と、頭の印で分ける)。Tektronix `.wfm` (WFM#001〜003、FastFrame は枠ごと、IQ は I と Q、デジタルは線ごと) と Rigol DS1000D/E/Z の `.wfm` (DS2000 以降・DHO は頭の印が合わず断る) |
| MDF | `.mf4` `.mdf` `.dat` | ASAM MDF 4 (DT・DZ・DL、合成チャンネル、未完了の `UnFinMF`) と MDF 3 のチャンネルを時間軸の折れ線で (SignalPlot) |
| MediBang Paint | `.mdp` | 層の一覧 (表示切り替え) と合成した絵。zlib/Snappy/FastLZ のタイル |
| JBIG1・CCITT FAX | `.jbg` `.jbig` `.bie` `.g3` `.g4` `.fax` | 画像に復号して表示 (JBIG は全解像度の段、FAX は幅と方式を自動判定) |
| MNG・JNG・IVF | `.mng` `.jng` `.ivf` | コマを再生 (IVF は WebCodecs。復号できなければ情報だけ)。`.mng` は動画の kind にもあるが、このビューアが先に取る |
| ブラシの先端 | `.abr` `.gih` `.gbr` | ブラシの先端の一覧と大きい 1 つ (`.gbr` は GIMP の頭のときだけ。Gerber は今までの行) |
| レイアウト文書 | `.idml` `.sla` | 見開きごとの頁と枠 (文字は枠の中に折り返す)、文章の一覧 (`.sla` は Scribus の頭のときだけ) |
| プロジェクトの木 | `.aep` `.dir` `.dcr` `.aepx` `.xfl` `.drp` | RIFX/XFIR のチャンクの木・集計・文字列 (`.dir` `.dcr` は RIFX/XFIR の頭のときだけ)。`.aepx` `.xfl`: XML の木。`.drp` と zip の `.xfl`: 中身の一覧 |
| CGM | `.cgm` | Metafile のビューアへ: バイナリとクリアテキストの線・面・文字・セル配列 |
| AviUtl | `.exo` | ProjectTimeline へ: AviUtl のオブジェクトをレイヤーごとの時間軸に |
| FL Studio プロジェクト | `.flp` | project-timeline: プレイリストのトラックとクリップ (パターンはピアノロール)・チャンネル/パターンの表 |
| Studio One の曲 | `.song` | audio-project: zip の中身・トラック/チャンネル・素材の一覧と song.xml (時間位置は単位が不明なので描かない) |
| Pro Tools セッション | `.ptx` `.ptf` `.pts` | audio-project: 版・サンプルレート・オーディオ/MIDI トラック名・リージョン (名前と長さ)・音声ファイル (ptformat 準拠、配置は読まない)。sniff は Pro Tools の印 |
| プラグインのプリセット | `.fxp` `.fxb` `.vstpreset` `.aupreset` `.vital` `.h2p` | audio-project: パラメータの表 (fxb は program の一覧、状態の塊はサイズと中の文字列)。VST3 は Info の XML、aupreset は XML/バイナリの plist、vital は JSON、h2p は Meta と key=value |
| ACID・Broadcast・ADM・Ambisonic の WAV | `.wav` (acid/axml/chna の印がある) `.wave` `.bwf` `.amb` | audio-project: WAV を鳴らし、acid の拍・テンポ・基準音、bext、cue、smpl、LIST、axml (ADM の番組・対象・チャンネル形式の表)、chna、iXML、アンビソニックの次数。Range 読みで data は読まない。ふつうの `.wav` は今までの音声プレーヤー |
| AAF / OMF | `.aaf` `.omf` | audio-project: AAF は cfb で mob (種類・名前・スロット数) とオブジェクトの木、OMF は Bento の印と OMFI の名前 |
| PSF 系 | `.psf` `.minipsf` `.psf2` `.ssf` `.dsf` (PSF の印) `.gsf` `.usf` `.2sf` `.qsf` ほか | audio-project: タグ (曲名・ゲーム・長さ・フェード・ライブラリ) とヘッダ。鳴らさない (DSD の `.dsf` は今までの経路) |
| Recomposer | `.rcp` `.r36` `.g36` | recomposer: MIDI に変換して既存の MIDI 再生 (ループ・小節の繰り返し・テンポ・音色を変換、機種ごとの命令は飛ばす)・曲名・コメント・トラック表 |
| MUCOM88 の曲 | `.mub` | audio-project: 版・チップ数・パート数・曲の情報 (#title など)。鳴らさない |
| PMD の曲 | `.pmd` (PMD の印) | pmd-song: FM 音源ビューアに `.m` の名前で渡して鳴らす。MMD のモデルは今までの mmd の行 |
| 一太郎 | `.jtd` `.jtdc` `.jtt` | OLE のストリーム一覧・概要情報・読める本文 (本文の並びは非公開なので整形しない) |
| TeX・XeTeX | `.dvi` `.xdv` | DVI はページに字を置いて SVG で描く (フォントは近似・幅は cmr10 の表)。XDV はヘッダと後書きだけ |
| OneNote | `.one` `.onepkg` | one は文字列 (ファイル順) と中の PNG/JPEG。onepkg は CAB のファイル一覧 |
| WinHelp | `.hlp` | 内部ファイルの一覧・|SYSTEM の題名・|TOPIC の LZ77 を展開して読める文字 |
| 電子書籍 | `.lit` `.lrf` `.pdb` `.prc` `.pml` | PalmDoc・eReader (PML)・PML の本文 (整形/元のテキスト)・LRF のメタデータと表紙・LIT はヘッダだけ (`.pdb` は PalmDoc/eReader のときだけ。分子は今までの行) |
| フォント (EOT) | `.eot` | 既存のフォントのビューア (EOT を FontFace に渡せる形にほどく。MTX 圧縮は不可) |
| フォントの字形 | `.pfa` `.pfb` `.bdf` `.pcf` `.fnt` `.glyphs` `.sfd` `.afm` | 字形の一覧 (Type 1 は charstring を実行・ビットマップは画素・Glyphs/SFD は輪郭)。AFM は字幅と外接枠の表。`.bdf` は STARTFONT のときだけ (EDF・Nastran は今までの行) |
