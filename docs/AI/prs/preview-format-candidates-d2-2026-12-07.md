# 依存を使うビューア (R3 の束 D2a〜D2d)・HDF5 と Typst ほかの変種 (V3a)・Olympus の oif (2026-12-07)

plan `preview-format-candidates-r3-2026-12-05.md` の D2 (と R1・R6) と、V (省いた変種) のうち V3a と V2b の oif。依存は D1 (prs `preview-format-candidates-d1-2026-12-05.md`) で入れたもの。
12-05 に書き終え、一時停止のあと 12-07 に 1 回の取り込みで合わせた。

## D2a アニメーションと譜面

- `lottie` (`.json` は先頭の鍵で判定・dotLottie の `.lottie`)・`rive` (`.riv`)・`svga` (`.svga`、2.x の protobuf と 1.x の zip を自前で読み、手を入れたプレイヤーの写しで描く)・
  `guitar-pro` (`.gp3` `.gp4` `.gp5` `.gpx` `.gp`、alphaTab で楽譜・タブ譜・再生)。`.gpx` は BCFZ/BCFS のときだけ (GPS の `.gpx` は地図のまま)。
- SVGA の npm の依存 `svgaplayerweb` は、コードが使っていない (CSP のため `eval` の 2 か所を直した写しを `public/libs/svga/` に置き、classic script で読む) ので外した
  (コンテナの中の pnpm で `--lockfile-only`)。写しの取り直し方は `public/libs/svga/README.md`。

## D2b データエンジン

- `data-engine`: DuckDB (`.duckdb`、読み取り専用で開き外部アクセスを切る・SQL の欄)・Arrow/Feather (`.arrow` `.arrows` `.feather`)・Access (`.mdb` `.accdb` `.eap`、パスワードの欄)。
- `vega` (`.vl.json` `.vg.json` `.vega` `.vegalite`、`$schema` が vega の `.json`。vega-interpreter で式を文字列から作らない。V3a で埋め込みの CSV/TSV も読む)・`root` (CERN ROOT、jsroot)。
- DuckDB の付きもの (`public/libs/duckdb/`) は git に入らない (利用者の判断待ち U37)。無いサーバーでは「この形式の部品がこのサーバーに入っていません」と出す。

## D2c 地図・顕微鏡・3D

- GeoMap にタイルの層 (PMTiles・MBTiles・MVT・GeoPackage) と GeoTIFF (GeoKey のあるものだけ。無い TIFF は画像のまま)。点群に LAZ (laz-perf)。
- 顕微鏡に WSI (`.svs` `.ndpi` `.scn`、V3a で 8 ビットの RGB は自然な色) と Zeiss LSM。
- `cad3d`: IFC (web-ifc、空間の木) と 3DM (rhino3dm、レイヤ)。rhino3dm は embind が `new Function` を使うので専用の worker に閉じ込めた。
- 衛星の軌道を satellite.js の SGP4 にした (R6。「近似」の断り書きは消した)。

## D2d 文書・HDF5・ログ

- `typst` (ブラウザで組版して SVG の頁。V3a で日本語の Noto と絵文字の字体、文書に CJK か絵文字があるときだけ読む)・`hwp` (旧い 5.x)・`chm` (LZX を自前で解く)・`d2`・
  `log-container` (MCAP・POD5)。
- `hdf5`: `.h5` `.hd5` `.hdf5` `.nwb` `.snirf` `.h5ad` `.loom` `.fast5` `.cgns` `.ims` と、中身が HDF5 の `.nc` (NetCDF-4)・`.mat` (v7.3)・`.set` (EEGLAB v7.3)。
  木・属性・形式ごとの要約・線/波形/ヒートマップ/表。V3a で LZF・Blosc・HDF5-LZ4・Zstd・bzip2・Bitshuffle・VBZ のフィルタを h5wasm の前で解く (`hdf5/h5filters.ts`)。
- HDF5 の行は `edf`・`netron`・`data-model`・`molecule-sim`・`earthSci` より前に置き、頭の HDF5 の署名で取る (Keras の `.h5` は断って Netron へ)。
  Q12 の DataModelPreview の「v7.3 は開けない」の分岐は届かなくなったので消した。
- Typst の worker も 3DM と同じ理由で `unsafe-eval` が要る。

## V3a・oif

- V3a: HDF5 のフィルタ・Typst の日本語の字体・Vega の CSV・WSI の RGB・プラスミドの地図のラベル (円形は外の 2 列に引き出し線、線形は長い名前を右へ)。
- V2b の Olympus `.oif` (設定の ini と隣の `<名前>.oif.files/` の TIFF): kind と sniff を入れた。兄弟のフォルダが要るので、smoke の 1 ファイルの台本では開けず、**画面は未確認**。

## CSP

利用者が 12-07 に「STEP と同じ形で入れる」と決めたとおり、rhino3dm と Typst の worker の応答にだけ STEP の worker と同じ方針 (`STEP_WORKER_CONTENT_SECURITY_POLICY`、ページの
`script-src` に `'unsafe-eval'` だけを足す) を付けた: `setup/container/80-caddy.sh` の `FRONTEND_OWN_POLICY_FILES` に `/assets/rhino3dm.worker-*` と `/assets/typstRender.worker-*`。
ページ本体の CSP は変えていない。番人は `stepImportWorker.test.ts` を STEP・3DM・Typst の配列で回す形にした (新しい試験のファイルは足していない)。`caddyFrontendPolicy.test.ts`・
`docs/architecture.md`・`deploy/content-security-policies.env` (コメント) も合わせた。DuckDB・Lottie・Rive・alphaTab・jsroot・IFC・D2・SVGA・Vega はページ本体の CSP のままで違反が出ない。

## THIRD_PARTY_NOTICES

`public/libs/` の同梱物 (svga・rive・alphatab・web-ifc・rhino3dm・laz-perf・sql.js) の節を足した。git に入らない DuckDB と Typst (Noto の OFL を含む) は、Release の資産にするかを決めてから足す。

## 取り込みで直したもの

- CHM: 最初の頁を TOC の `local` のまま引いていた・`resolveRef` が base `/` で `//index.htm` を作っていた (ru1c.chm が開けなかった)。
- Typst: typst.ts が SVG の末尾に付ける `<script>` が裸の `&&` を含み、SVG が XML として不正で `<img>` に描けなかった。worker で返す SVG から `<script>` を落とした。
- HDF5 の素のルートに案内文。顕微鏡の情報欄の長い見出しを短く。`lottie` と `vega` の `.json` の行は `netron` の直後 (前に置くと索引と線形走査の一致の試験が `bin.index.json` などで落ちた)。

## 確かめたこと

- tsc 0・eslint 0・`src` 全体の vitest (落ちたのは既知の cssModules の 3 件と、まだ取り込んでいない束の番人だけ)。コミットの前に、ステージした木だけで tsc と番人を流した。
- 画面: 本番ビルドで `e2e/viewer-smoke.mjs` の 67 行を流し、66 行が通った。残る `plain.hdf5` (素のルートとデータセット 1 つ) は、木と案内文が出ていて「描かれた文字が 100 字未満」の判定に掛かる誤検知。
  CSP は、worker にだけ本番と同じヘッダーを付ける写しの serve でも流し、Typst・D2・3DM・SVGA・Vega のコンソールに `eval` の違反が 0 件だった。
- 拡張子の取り合いを見本で確かめた: `.set` (v5 は edf・v7.3 は hdf5)・`.nc` (NetCDF-3 は earthSci・Amber は molecule-sim・NetCDF-4 は hdf5)・`.mat` (v4 は data-model・v7.3 は hdf5)・
  Keras 風の `.h5` は netron・Godot の `.scn` は game-report・`.svs` は microscopy。
- 確かめていないもの: SVGA 1.x・画像入りの dotLottie・NDPI・本物の時系列つき NWB と Imaris・JPEG 2000 の WSI・本物の Keras の `.h5`・`.eap`・lz4 の Feather・パスワード付きの Access・oif の画面。
