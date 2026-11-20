# FM 音源ビューア F12 (a)(c)(d): `.mdx` と `.bgm` のサーバー側の判定 (2026-11-20)

方針: [fm-music-viewer-remaining-2026-11-15.md](../plan/open/fm-music-viewer-remaining-2026-11-15.md) の F12。

## 変えたもの

| ファイル | 内容 |
| --- | --- |
| `core/src/song_text.rs` | `looks_like_mdx`・`mdx_lines` (曲名、Shift_JIS)・`looks_like_musica` (libkss の `KSS_isBGMdata`、16 ビットの折り返しも写す)。`reads_text` に mdx を足した (bgm は言葉が無いので入れない) |
| `core/src/media_types.rs` | SHARED に mdx・bgm の行。名前だけでは何も取らず、中身で決める |
| `src/common/song_tags.rs` | `.mdx` の曲名を `format: "mdx"` で読む |
| `fmSongRows.test.ts` | `NOT_YET_SNIFFED` を消し、ビューアの共有名が全部サーバーにあることを見る |

## 検証

- ビューアの TS (`mdxSniff.ts`・`kssSniff.ts`) と Rust の答えを、構造を持たせて壊した 6,000 件 (BGM 3,000・MDX 3,000、取る側は 1,933 と 1,717) で突き合わせて**差 0**。この突き合わせは一時の試験で流し、リポジトリには入れていない (固定の例だけ試験に残した)。
- `rag-core` の `song_text` 24 件・`media_types` 13 件・`fs` の `song_tags` 13 件・vitest `fmSongRows` 3 件が通る。eslint 0。
- 注意: `cargo test -p fs` は並列を絞らないと OOM (137) で 2 回落ちた。`-j2` と `MemoryMax=8G` で通る。
