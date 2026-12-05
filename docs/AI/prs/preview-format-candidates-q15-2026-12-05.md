# 古いアーカイブ・光ディスク・msi・pkg・Outlook をサーバーで読む (R3 の束 Q15、2026-12-05)

plan `preview-format-candidates-r3-2026-12-05.md` の Q15 (R2・R10 の続き。prs `preview-format-candidates-r2-2026-12-05.md`・`preview-format-candidates-r10-2026-12-05.md`)。
読むのは全部パーサ補助 `rag_parse` (変換用の利用者の子) で、展開は宣言した大きさと既存の上限で止め、CRC を確かめる。新しいクレートは無い (delharc・cab・roxmltree ほかは lock にあった)。

## 足したもの

| 形式 | 一覧 | 取り出し |
| --- | --- | --- |
| shar | here-document の区切りだけを読む (中のスクリプトは実行しない。`sed 's/^X//'` の接頭辞を外す) | ○ |
| hqx (BinHex 4) | ヘッダと fork の CRC | ○ |
| ARC | ○ | 方式 1〜4・8 (動的 LZW は自前)・9。5〜7 は 422 |
| ZOO | ○ | 格納・LH5・LZD |
| ARJ | ○ | M0〜M4 (M4 は自前) |
| StuffIt (〜1.5) | ○ | 方式 0〜2。3 (Huffman) と 13 は 422。SIT5/3.0 の形は読めない |
| Quake の pak | `PACK` の印のときだけ | ○ (自作の見本だけ) |
| ISO 9660 (iso・img・mdf・nrg・cdi) | Joliet → Rock Ridge → ふつうの名前。2048/2352/2336 バイトのセクタ | ○。マルチセッションと複数エクステントは読まない。`ccd` は制御のテキストなので取らない |
| msi | `File` の表と CAB (フォルダのパス付き) | MSZIP・LZX。Quantum と外の CAB は読まない |
| pkg (xar) | `<部品>/Payload/...` | gzip・bzip2・xz・pbzx の上の cpio (自作の見本だけ) |
| pst/ost・olm | 新しいビューア `MailArchivePreview`: フォルダの木・メッセージの表・本文 (2000 通・1500 字まで)。添付は名前と大きさ | — |

- 拡張子が他と重なるもの (`.arc`・`.pak`・`.mdf`・`.iso`・`.img`) は、新しい行 `archive-listing` の sniff が頭で取り、`.iso`/`.img` は「エミュレータで起動する」へ切り替えられる。
- PST は Unicode と permute の暗号だけ。ANSI と cyclic の暗号は断る。

## 確かめたこと

- 本物の見本: Aaru のコーパス (ARC・ZOO・ARJ・StuffIt 1.5)・shar 3・hqx 3・7-Zip の msi (106 ファイル、LZX の CAB から取り出し)・octa.pst・loom.pst・sample.olm。
  ISO は作った Joliet/ふつうの ISO と raw の mdf/img・nrg・cdi で md5 が一致。
- `cargo clippy -p fs --lib` 0・`cargo test -p fs --lib -- archive parse_helper parse_run` 26 件通る (パーサ補助だけが delharc と cab を使う番人の許可に `archive_stream/retro.rs`・`msi.rs` を足した)。
  tsc 0・eslint 0。
- **画面の台本 (`viewer-smoke.mjs`) では確かめていない** (一覧はサーバーの答えが要る)。次の取り込みで模擬の答えか dev で確かめる。
