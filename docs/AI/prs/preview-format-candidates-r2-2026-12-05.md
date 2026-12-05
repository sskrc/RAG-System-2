# サーバーで読む形式: 圧縮・パッケージ・古いアーカイブ・Anki (2026-12-05)

方針は `preview-format-candidates-remaining-2026-12-05.md` の R2。

## 変えたもの

- **単体の圧縮** `.zst` `.xz` `.lzma` `.lz4`: 中身 1 つのアーカイブとして一覧に出す (名前は拡張子を外したもの、大きさは復号した大きさ。上限を超えたら下限で、一覧は「切れた」)。
- **圧縮した tar** `.tar.zst` `.tzst` `.tar.xz` `.txz` `.tar.lz4` `.tar.lzma`。tar からの**取り出し**も新しく入れた (前は zip・7z・rar だけ)。`.tar`・`.tar.gz`・`.tar.bz2` も取り出せる。
- **zip のパッケージ** `jar war ear nupkg whl egg vsix xpi crx apk aab ipa msix appx` は zip の道、`gem` `crate` `pax` は tar の道。
  一覧の上に、パッケージの名前と版を出す (`archivePackageInfo.ts`: MANIFEST.MF・METADATA・PKG-INFO・nuspec・package.json・manifest.json・Cargo.toml・deb の control・AppxManifest.xml)。
- **古いアーカイブ** `cpio` (newc/crc/odc)・`ar` (GNU/BSD の長い名前)・`deb` (control/ と data/ の下に)・`rpm` (payload の cpio、gzip/xz/zstd/bzip2/lzma)。
- **漫画** `.cbt`。
- **Anki** `.apkg` `.colpkg`: `GET files/:uuid/anki/cards` (SQLite の経路の隣、持ち主と共有の両方)。パーサの子 (`rag_parse`) の `anki-cards` が
  `collection.anki21b` (zstd)・`anki21`・`anki2` の順に選び、上限の中で一時ファイルに書いて読み取り専用で開く。画面はデッキの一覧と先頭 500 件のノート
  (欄の HTML は動かない DOMParser でテキストにする)。
- **SQLite の形式** `db3` (ROS 2)・`aup3` (Audacity)・`sut` (Clip Studio のブラシ)・`anki2` を `sqlite` の kind へ。
- 新しい復号は全部パーサの子で動く (`common/archive_stream.rs`)。一覧は復号後 `ARCHIVE_LIST_MAX_READ` まで、取り出しは既存の上限、途中を読み飛ばす量は
  `ARCHIVE_SOLID_SKIP_MAX_BYTES`、xz/lzma の辞書は 256 MiB まで。
- 新しいクレートは `lz4_flex` (MIT) と、それが引く `twox-hash` (MIT)。`zstd`・`lzma-rust2` 0.25 は zip の依存として lock にあったものを直に使う。

## 確かめたこと

- `cargo clippy -p fs --lib` 警告 0・`cargo test -p fs --lib -- archive parse_helper parse_run sqlite_preview` 31 件通過。
- 小さな見本を手で作り、デバッグ版の `rag_parse` で一覧と取り出しを流した (3 GB の zstd の爆弾・2 GB の tar.zst の爆弾は上限で止まる)。試験は足していない。
- tsc・eslint 0・vitest は既知の cssModules の 3 件だけ (kicadPcbLayers の時間の試験は負荷の下で落ち、単独で通る)。
- dev には入れていない。

## 残したもの

remaining の R10 (`.cba`・`.br`・`.z`・アーカイブの中のファイルのプレビュー・Zarr)。
