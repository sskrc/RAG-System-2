# フォルダの形式 (S1c・S1e) とディスクイメージの画面の側 (S1a・S1d) (2026-12-07)

plan `preview-format-candidates-r3-2026-12-05.md` の S1 の残り。フォルダの形式は R2 の Zarr (prs `preview-format-candidates-r10-2026-12-05.md`) の道を一般にしたもの。
ディスクイメージのサーバーの読み手は先のコミット (prs `preview-format-candidates-s1-2026-12-07.md`) で、ここでは画面が一覧へ回す側を入れた。

## フォルダを 1 つのファイルとして開く道 (S1c)

- `Viewers/folderFormats.ts`: `FOLDER_FORMAT_KINDS` (zarr・ufo・mff・dsym・sparsebundle・logarchive・dra・fileGdb・kvStore・agilentRun)・`isFolderFormatName`
  (エクスプローラと共有の画面の `openFile` が `isZarrFolderName` の代わりに使う)・行の props の 3 つ (`folderViewerProps`・`folderExitProps`・`siblingViewerProps`)。
- `Viewers/Common/useFolderReader.ts`: フォルダの中を名前で読む (`readBytes`・`readText`・`readJson`・`list`)。既存の道 (`files/:uuid/relative`・`metadata/:ino/children`・
  `shares/:token/children`) だけを使い、新しい API も権限の広がりも無い。Zarr のビューアもこれで読むようにした (動きは同じ)。
- `ViewerMatch` に `folderOnly` を足し、`chooseViewer`/`viewerCandidates` は `isFolder` が偽のときその行を飛ばす (`FullPreviewOverlay` が `file.kind === 'Directory'` を渡す)。
  `.d` (D 言語)・`.gdb` (GDB のスクリプト・Firebird) のファイルは今までどおりテキストなどで開き、フォルダのときだけ下のビューアになる。
  `folderOnly` の行: zarr・ufo・mff・folder-doc・resolve-archive・file-gdb・folder-data。`.foam` と `.mrxs`/`.vms` はファイルなので付けない。

## フォルダの形式

- S1c: UFO のフォント (`GlyphFontPreview` で既定の層の字形)・EGI の MFF (`EdfPreview` の脳波)・`.dSYM`・`.sparsebundle`・`.logarchive` (`FolderDocPreview` で要約と木)・
  DaVinci Resolve の `.dra` (`ResolveArchivePreview`)・OpenFOAM の `.foam` (隣の `constant/polyMesh` の格子、`OpenFoamPreview`)・Bruker NMR のフォルダの軸。
- S1e: Esri File Geodatabase の `.gdb` (表の一覧・行・形を地図に、`GdbPreview`)・LevelDB/RocksDB (`.leveldb` `.rocksdb`、キーと値の表、Snappy は自前)・
  Agilent MassHunter の `.d` (全イオンクロマトグラム、`FolderDataPreview`)・MIRAX の `.mrxs` と Hamamatsu の `.vms` (隣のファイルの画像を顕微鏡のビューアで、`SlideFolderPreview`)。
- `openfoam` と `slide-folder` は隣のファイルを読むので `needsServer`。

## ディスクイメージの画面の側 (S1a・S1d)

- `archive` の kind に S1a の 17 個 (`squashfs` `sqsh` `snap` `appimage` `cramfs` `romfs` `ext2` `ext3` `ext4` `fat` `fat12` `fat16` `fat32` `exfat` `udf` `jffs2` `chd`) と
  S1d の 8 個 (`hfs` `dmg` `sparseimage` `apfs` `ntfs` `wim` `esd` `swm`)。
- `sniffArchive`: `.img` `.iso` は ISO 9660 のほか UDF・FAT/exFAT の起動セクタ・ext・SquashFS・cramfs・romfs・JFFS2 の頭の印でも一覧へ。`.mdf` `.nrg` `.cdi` は ISO 9660 か UDF。
  起動できる FAT の `.img` もアーカイブの一覧になる (取り込みの指示どおり)。足した 25 個の拡張子は、既存の kind とも `ROM_SYSTEMS` とも重ならない。

## 取り込みで直したもの

- `GdbPreview.tsx`: 表の数の文で翻訳の引数の名前が違い、画面に `{{count}}` が出ていた (smoke の画像で気づいた)。
- `registry.test.ts` の `findViewer` は `isFolder=true` で引く (期待値は変えていない)。
- `e2e/viewer-smoke.mjs` にフォルダの行 (`folder: true`、下の木を模擬の API が子として返す) と、`e2e/lib.mjs` の相対の解決をフォルダの中で。`e2e/README.md` に書いた。

## 確かめたこと

- tsc 0・eslint 0・`src` 全体の vitest (454 ファイル、落ちたのは既知の cssModules の 3 件だけ)。
- 画面: 本番ビルドで smoke の 8 行のうち 7 行が通った (sparsebundle・dSYM・logarchive・GDAL の本物の GDB・Agilent の 2 本・`.vms`)。`ufo` は家族の情報と字形 3 つが描けているが、
  字形の SVG が台本の「大きい SVG」の基準より小さく「何も描かれていない」と出る誤検知 (台本は緩めていない)。GDB の `{{count}}` を直した後のビルドでは流し直していない。
- 確かめていないもの: MFF・RocksDB の本物・OpenFOAM・MIRAX・LevelDB の画面 (この機械のアプリの保存領域は読まない決まりで、自作の見本も作れなかった)・`logarchive` のタグの名前・
  ディスクイメージの一覧の画面 (サーバーが要る)。
