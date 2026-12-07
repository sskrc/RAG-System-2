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
