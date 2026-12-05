# アーカイブの中のファイルのプレビュー・Zarr・.br と .z (2026-12-05)

方針は `preview-format-candidates-remaining-2026-12-05.md` の R10。R2 (`preview-format-candidates-r2-2026-12-05.md`) の残り。

## 変えたもの

- **アーカイブの中のファイルのプレビュー**: `ArchiveViewer` の一覧でファイルの行 (名前はボタン) を押すと、`archive/extract` で取り出して、`FullPreviewOverlay` を
  `detachedFile` (チャットの添付と同じ「バイトだけで開く」道) で上に重ねる。取り出しは 1 回で、`blob:` の URL にして渡す。
  上限 (`archive_extract_max_bytes`) を超えれば 413 が返るので、一覧の上に「プレビューで開ける大きさを超えています」と出す。暗号化された zip の行は開かない。
  共有では `shareToken` を渡し、取り出しは共有の経路 (`archiveExtractUrl`) を通る。閉じる (×・Escape) と一覧に戻る。
  中のファイルがアーカイブのときは「サーバーが要るビューア」なのでバイナリで開く (入れ子は読まない)。
- **Zarr**: `*.zarr` のフォルダを、エクスプローラ・共有で開くと (`openFile`・`openSharedFile`)、中に入らずプレビューが開く。ビューア `zarr`
  (`ZarrPreview.tsx`・`zarr/zarrMeta.ts`)。v2 (`.zgroup` `.zarray` `.zattrs`) と v3 (`zarr.json`) のグループの木・配列の形・チャンク・型・フィルタと圧縮・欠損値・属性・
  最初のチャンクの値 (最小・最大・平均、2 次元以上は最初の面を図に)。値を読むのは無圧縮・gzip・zlib だけ (fflate、メタデータが約束する大きさの
  出力バッファに伸ばし、超える入力は拒む)。blosc・zstd・順序 F・フィルタ付きは名前を出すだけ。プレビューの「フォルダとして開く」でふつうのフォルダに入る。
  - 中身は既存の経路だけで読む: メタデータとチャンクは `files/:uuid/relative?path=` (フォルダの uuid が基点。持ち主の道は作者も見える範囲、共有の道は共有の根が床)、
    子の一覧は持ち主なら `metadata/:ino/children`、共有なら `shares/:token/children?uuid=`。新しい経路も権限の緩めも無い。
    配列のフォルダは一覧にせず (チャンクが数万ある)、フォルダごとに `zarr.json`・`.zarray`・`.zgroup`・`.zattrs` を取りに行って決める。木は 300 件・深さ 6 まで。
  - フォルダのプレビューでは、ダウンロードのボタンを出さない (`canDownloadContent`)。
- **`.br` と `.z`**: `archive_stream.rs` に `Codec::Brotli` (`brotli-decompressor`) と `Codec::Compress` (自前の `lzw_z.rs`: compress の LZW、9〜16 ビット、ブロックモード・
  幅の切り替えでの群の捨て方まで)。`br` `z` は中身 1 つ、`tar.br` `tar.z` `taz` は tar。上限は他の圧縮と同じ (`Decoded` の予算)。
- 画面の種類 `archive` に `br` `z` `tar.br` `tar.z` `taz`、新しい種類 `zarr`。翻訳 (ja・en)・`docs/frontend-preview.md`。

## 新しいクレート

`brotli-decompressor` 6.4.2 (BSD-3-Clause/MIT、解凍だけ)・`alloc-no-stdlib` 3.0.0・`alloc-stdlib` 0.3.0 (BSD-3-Clause)。`deny.toml` は無い。

## 行わなかったもの: ACE (`.ace` `.cba`)

純 Rust の復号器のクレートは `unarc-rs` (MIT OR Apache-2.0) があり、ACE の読み手はその中にある (`src/ace/` 2109 行: LZ77 243・ハフマン 425・ビットストリーム 149・
ヘッダ 232・アーカイブ 756・暗号 84・CRC 65・パスワードの検証 134)。クレートは ARC・ARJ・ZOO・HA・UC2 ほか 30 形式を 1 つにまとめたもので、
`rars`・`sevenz-rust2` 0.24・`lzma-rust2` 0.24・`zip` 9.1・`ruzstd`・`lzxd`・`delharc` 0.8 ほか 20 近くを引き、このリポジトリの lock にある版と食い違う
(`sevenz-rust2` 0.22・`lzma-rust2` 0.20 と 0.25)。自前で書く量は、暗号とパスワードを除いても ~1700 行で、500 行の目安を超える。
どちらも一形式のために大きすぎるので、書かず・入れていない。`ace`・`cba` は今のまま (サーバーに読み手が無く「未対応」)。入れるなら、`unarc-rs` を
`default-features = false` で入れてパーサの子の中だけで使う (依存の重複と `cargo audit` を利用者が見て決める) か、`src/ace/` の MIT/Apache の部分を出典つきで写すか。

## 確かめたこと

- `cargo clippy -p fs --lib` 警告 0・`cargo test -p fs --lib -- archive parse_helper parse_run` 26 件通過。
- `.Z` は Python で書いた compress 互換の書き手 (群の切り捨てまで) の 4 つの見本 (9〜16 ビット・ブロックモードあり/なし・表が満杯でクリア) を `gzip -d` で確かめてから、
  デバッグ版の `rag_parse` の出力と元が一致 (774187 バイト)。`.br` は圧縮の無いメタブロックを手で組んだ見本、`tar.br`・`tar.Z`・`taz` の一覧と取り出し、上限 (ENTRY_TOO_LARGE)。試験は足していない。
