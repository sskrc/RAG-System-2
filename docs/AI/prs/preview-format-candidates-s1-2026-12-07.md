# サーバーの行: ディスクイメージの一覧・StuffIt と PST の残り (R3 の S1 と Q15 の続き、2026-12-07)

plan `preview-format-candidates-r3-2026-12-05.md` の S1 (記号 S の行) と、Q15 (prs `preview-format-candidates-q15-2026-12-05.md`) で残した StuffIt と PST。
行の見立ては research `preview-format-candidates-r3-triage-2026-12-05.md` の 18 節ほか。読み手はどれも `rag_parse` の子 (変換用の利用者) で動き、展開は既存の上限
(`ARCHIVE_LIST_MAX_READ`・`archive_extract_max_bytes`・取り消し) を通る。中のファイルは R10 のアーカイブの中のプレビューでそのまま開ける。
画面の側 (`archive` の kind と `sniffArchive` の頭の印) は、取り込みの別のコミットで入る。

## StuffIt と PST (Q15 の残り)

- StuffIt の方式 3 (静的 Huffman) と 13 (LZ + Huffman、窓 64 KiB) を `archive_stream/sit_codec.rs` に自前で書いた。方式 15 (Arsenic) は一覧だけ。
  SIT5 (`StuffIt (c)` の頭) の一覧と、方式 0・13 の取り出し (`retro.rs` の `walk_sit5`)。暗号は断る。
- 方式 13 の固定の表 (メタ符号 37 個と定義済みの長さの表 5 組) は、KarpelesLab/compcol (MIT) の `src/sit13/tables.rs` から写した (`sit13_tables.rs`)。
  compcol は表の出どころを書いておらず、同じ表を LGPL の XADMaster から作ったと書くクレートもある。利用者が 12-07 に「MIT の表示を付けて使う」と決め、
  `THIRD_PARTY_NOTICES.md` に全文を足した。XADMaster と stuffit-rs (XADMaster の写し) のコードは読んでいない。
- PST の ANSI (版 14・15、32 ビットの BREF・頁の末尾の並び・ブロックの尾の大きさ) と、cyclic の暗号 (MS-PST 5.2、鍵は BID の下位 32 ビット)。4 KiB 頁の版 36 は断る。
- 確かめたこと: Aaru の StuffIt 1.5 と 3.0 の CORPUS (方式 3 の 1 ファイルと方式 2 の 28、方式 13 の 29 ファイルが CRC で一致)、compcol の見本で定義済みの表 4・1・5・2 と動的表、
  SIT5 は方式 0 の見本 3 つ。PST は ANSI の 2 本と Unicode の 5 本、cyclic は既存の PST を符号化し直した複製 3 本 (公開の本物の見本は無い)。
  定義済みの表 3 と SIT5 の中の方式 13 は見本が無く未確認。

## ファイルシステムのイメージ (`archive_stream/fsimage/`)

- SquashFS v4 (gzip・lzma・lzo・xz・lz4・zstd、`.snap`、ELF の後ろを探す `.appimage`)・cramfs・romfs・ext2/3/4 (extents・間接ブロック・ハッシュ木)・FAT12/16/32 と exFAT・
  UDF (通常と sparable の区画)・JFFS2 (none・zlib・rtime・lzo)・CHD v5 (zlib・lzma・zstd・cdzl・cdlz・cdzs。CD は中の ISO 9660 を Q15 の読み手で)。LZO は自前。
- `.img` `.iso` `.mdf` `.nrg` `.cdi` に ISO 9660 の印が無いときは、UDF と上の形式の頭の印で振り分ける。ISO 9660 と UDF の両方があるディスクは、Joliet か Rock Ridge の名前があれば
  ISO 9660、8.3 の名前だけなら UDF で見せる (`optical.rs`)。
- 断るもの: CHD の FLAC (`cdfl`)・親付き・v1〜4 とハード ディスクの CHD (頭の情報のテキストになる)・UDF のメタデータ区画と VAT・ext のインラインデータと暗号化・JFFS2 の lzma と rubin。
- 確かめたこと: `mksquashfs`・`mkfs.*`・`mcopy` で作った見本の全ファイルで、一覧と取り出しが元と一致。CHD は `chdman` と同じ形で書いた自作の見本だけ (本物の CHD は未確認)。
  壊した見本 350 回で panic・固まりなし。

## Apple と Windows のディスクイメージ (`archive_stream/diskimage/`)

- HFS+/HFSX (カタログの B 木・extents overflow・リソースフォークは名前と大きさ・decmpfs は zlib だけ)・DMG (UDIF: 無圧縮・ゼロ・zlib・bzip2・ADC・LZFSE・LZMA のチャンク、APM と GPT の区画)・
  sparseimage・APFS (暗号化と decmpfs の中身は断る)・NTFS (自前。LZNT1 と WOF の XPRESS/LZX、名前付き stream の名前、EFS と dedup は断る)・
  WIM/ESD/SWM (XPRESS・LZX・LZMS、solid の資源。`.swm` は 1 本目だけ)。DMG とディスクの中の FAT・ext も S1a の読み手で読む (`Read + Seek` の汎用にした)。
- 新しいクレート: `lzfse_rust` 0.2.1 (MIT OR Apache-2.0、依存なし、C なし)。`cargo audit` (`.cargo/audit.toml`) でこのクレートへの勧告は 0。
  別件で、既存の `curve25519-dalek 5.0.0` (`jsonwebtoken`・`openidconnect` から) に RUSTSEC-2026-0620 が出ている (このコミットとは無関係。plan の残りに書く)。
- NTFS の `ntfs` クレートは圧縮を読めず依存が 15 ほど増えるので使わず、自前で書いた。XPRESS・LZX・LZMS の動き方は wimlib のソースを読んで確かめたが、コードは写していない。
- 確かめたこと: 自作と公開の見本 (dfvfs の本物の sparseimage と zlib の DMG ほか) で、一覧と取り出しを 7z の出力と比べて一致。303 MB の本物の LZX の WIM (一覧は 1 万件で打ち切りの印、
  DLL/EXE の E8 の戻しを含む 8 ファイルが一致)。LZMS と solid は GPL のリポジトリの小さな見本だけで確かめた (見本はリポジトリに入れない)。大きな本物の ESD は未確認。

## 確かめたこと (全体)

`cargo clippy -p fs --lib` 警告 0・`cargo test -p fs --lib` 全体 1697 件が通った (新しい試験は書いていない、利用者の指示)。
全体を流して落ちた番人 2 つは原因から直した: LZMS のスロットの表を遅延の `OnceLock` から `const fn` で作る表に (`mutable_statics`)、
同じ本体の関数 4 組を 1 つに (`duplicate_functions`: retro の LZW の `read`・`u64_at` は core の `zip_open` のものを使う・DMG と sparseimage の `seek`・UTF-16 BE の名前)。
