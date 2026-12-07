# 一覧の「高」の拾い漏れ (R3 の W3、2026-12-07)

plan `preview-format-candidates-r3-2026-12-05.md` の W3。12-07 の数え直しで、元の一覧 (`docs/preview-format-candidates.md`) の実現性「高」なのにどの kind にも無い拡張子が 97 あり、
そのうち条件付きのライセンスの依存 (user-actions の U40) でないものを 3 つに分けた: W3a (既存のビューアへ)・W3b (新しい小さなビューア)・W3c (サーバーのアーカイブ)。

## W3c サーバー (`common/archive_stream/`)

- `.snappy` (framed、CRC-32C を確かめる) と `.lzo` (lzop、adler32/crc32 を確かめる。LZO1X の復号は S1a の `fsimage/lzo`): 単一のファイルの圧縮として `.zst` `.xz` と同じ道 (`codecs.rs`)。
  Snappy のクレートは Cargo.lock に無く、自前で書いた。新しいクレートは無い。
- `.oci` (OCI のイメージの tar): tar として一覧し、`index.json` と manifest から層・config・manifest の blob に分かる名前を付ける (`oci.rs`。複数のイメージは `image1/` ほかに分ける。層の中は開かない)。
- `.cso` (deflate の CISO): 展開しながら中の ISO 9660 (無ければ FAT/ext) を一覧 (`discfile.rs`)。ZISO (LZ4) は読まない。
- `.mds` (Alcohol 120%) と `.ccd` (CloneCD): 隣の `.mdf`/`.img` を読む道がサーバーの一覧に無いので、目録の情報を 1 つのテキスト (`mds-info.txt`/`ccd-info.txt`) にする。本体の `.mdf`・`.img` は今までどおり読める。
- `.dsk` `.woz` (`floppy.rs`): Apple II の DOS 3.3 と ProDOS (35/40 トラック、DOS 順と ProDOS 順)・WOZ1/WOZ2 のビット列から 6-and-2 を復号・Amstrad CPC と Spectrum +3 (`MV - CPC`/`EXTENDED`) の CP/M のディレクトリ・
  MSX/PC の FAT12。頭と中身で見分け、どれでもなければ断る。コピー防止のディスクは理由を出して断る。
  MSX-DOS のフロッピーは起動セクタに 0x55 0xAA が無いので、`fsimage/fat.rs` はフロッピーの大きさで FAT らしい BPB のときだけ印なしでも受ける。
- `.sea` (自己解凍の StuffIt): プログラムの後ろの StuffIt 1.x (`rLau`) か StuffIt 5 の印を探して、StuffIt の読み手へ (`retro.rs` に開始位置のずれ `walk_sit_at`)。
- 断る: `.sitx` (StuffIt X、仕様が非公開)。行わない: `.flatpak` (OSTree の static delta)・`.ex01` `.aff` `.aff4`・`.cram`。
- 確かめたこと: `cargo clippy -p fs --lib` 警告 0・`cargo test -p fs --lib` 全体 1697 件。デバッグ版の `rag_parse` で、本物の `lzop` の出力・`podman save` の OCI・本物の `.mds` 2 つ・
  本物の DOS 3.3/ProDOS の `.dsk`・WOZ1/WOZ2・CPC/+3 のディスク 3 つ・`mformat` の 720K で一覧と取り出しが元と一致。Snappy・CSO・`.ccd`・`.sea` は自作の見本だけ (StuffIt 5 の `.sea` は未確認)。
  壊した入力を各形式 25 回流して panic・固まりなし。新しい試験は書いていない。
- 画面の側 (`archive` の kind に拡張子を足す) は、W3a・W3b と一緒の取り込みのコミットで入る。

## W3a 既存のビューアへ

- 別名: `.geotiff` `.cog` (GeoMap の GeoTIFF)・`.tgs` (gzip した Lottie)・`.ifczip` (zip の中の IFC)・`.gp7` `.gp8` (alphaTab)・`.ilbm` `.lbm` (既存の IFF)・`.nc4` (`.nc` と同じ振り分け)・
  `.bif` (Ventana の WSI、TIFF の頭)・`.ddb` `.ipc` `.eapx` (DuckDB・Arrow・Access、頭の印)・`.mdoc` (man)・`.cal` (`BEGIN:VCALENDAR`)・`.pro` (ChordPro の指令か和音。Qt と Prolog は断る)・
  `.shv` (刺繍)。
- 読み手を足した: dBase と FoxPro のメモ `.fpt` `.dbt` (`dataTable/memo.ts`)・USGS の ASCII DEM `.dem` (`geo/usgsDem.ts`)・OpenUSD の crate `.usdc` と頭が crate の `.usd` (版・節・トークンの表、`dcc/usdc.ts`)・
  ゲーム機の ROM の頭 `.a26` `.a78` `.lnx` `.pce` `.col` `.vec` `.rom` (`gameData/consoleRom.ts`。エミュレータの道 `ROM_SYSTEMS` とは重ならない)。
- `.cso` はゲームの頭でなくアーカイブの一覧にした (中の ISO の一覧の方が役に立つ。W3c)。
- 対応済みだった: `known_hosts` (P17)・`.copc.laz` (`.laz` として開く)。行わない: `.ifcxml` (web-ifc は STEP だけ)・`.ptb` `.tg` (alphaTab に読み手が無い)・`.q0` `.q4` (仕様を確かめられない)・
  `.csd` (裏の取れる資料が無い)・`.jag` (頭の印を確かめられない)・`.bgeo.sc` (`.sc` が重なる)。

## W3b 新しいビューア

- 脚本 (`.fountain` `.fdx` `.celtx`、`ScriptPreview`)・Twine (`.tw` `.twee`、パッセージと分岐の図)・複式簿記 (`.ledger` `.hledger`、取引・勘定の木・月の収支)・
  IDL (`.proto` `.thrift` `.avsc` `.fbs`、木とフィールドの表、整形と元のテキスト)・Protocol Buffers のバイナリ (`.binpb`、スキーマなしの木)・Minecraft のパック (`.mcworld` `.mcpack` `.mcaddon`、
  manifest・アイコン・Bedrock の NBT の `level.dat`)・Unix sc の表 (`.sc`、sniff)・Seamly2D/Valentina (`.val` 型紙の図・`.vit` 採寸の表)・JBIG2 (`.jb2` `.jbig2`)。
- 既存に足した: バイナリ JSON に Ion (バイナリとテキスト。テキストは `$ion_1_0` があるときだけ、`.ion` は Ion のシェルのスクリプトと重なる)・Smile・FlexBuffers、devArtifact に `.gcno`、
  ゲームの音に FMOD の `.fsb` (FSB5 の一覧。PCM と IMA ADPCM は鳴らす。Vorbis は setup の表を同梱できず一覧だけ)。
- JBIG2 は `pdfjs-dist` が依存に無いので、頁ごとに JBIG2Decode の PDF に包み、ブラウザの PDF の表示に渡す。PdfPreview と同じ理由で枠に sandbox を付けられず、
  `iframeSandbox.test.ts` の許可に足した (ファイル自身のバイトから作った `application/pdf` の Blob の URL だけ)。
- Seamly の本物の `.val` は 79 点のうち 62 点を解ける (残りは書いていない点の種類)。
- 行わない: Saleae `.logicdata` (公開の仕様も読み手も無い)・`.cov`・`.sd`・`.pat` (拡張子が重なり、中身の印で取れる形式が無い)。

## 取り込み

- 新しい kind 9 つ (script・twine・ledger・idl・protoWire・minecraftPack・scSheet・seamly・jbig2)。Registry の 9 行は `vega` の後。`archive` の kind に W3c の `snappy` `lzo` `oci` `mds` `ccd` `dsk` `woz` `sea` `cso`
  (`.sitx` は足さない)。重なりの表は `nc4: hdf5 > earthSci` だけ増えた。`twine/palette.ts` を `viewerColors.test.ts` の許可に。
- tsc 0・eslint 0・`src` 全体の vitest (454 ファイル、落ちたのは既知の cssModules の 3 件だけ)。本番ビルドで smoke の 52 行を流し、CSP・ページのエラー・生の翻訳の鍵は 0。
  「何も描かれていない」と出た 4 行 (`ls.mdoc`・`x.cal`・小さな Ion と FlexBuffers) は 21〜128 バイトの見本で、画像では正しく描けている (台本の文字数の下限の誤検知)。
  NAD27 の `utm.geotiff` は既存の GeoTIFF と同じく「地図に載せられない座標系」で情報だけ。
- 確かめていないもの: Twine の分岐の図を押した後の画面・本物の Ventana の BIF・`.eapx`・`.shv`・ROM の頭 (自作の見本だけ)・FSB4・celtx と Smile と FlexBuffers と Minecraft のパック (自作)・
  JBIG2 が実際のブラウザの PDF の表示で出るか・W3c の一覧の画面 (サーバーが要る)。
