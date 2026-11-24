# 残りのパーサを rag_parse に出した (2026-10-31)

方針: [security-leftovers-fixes-2026-10-30.md](../plan/done/security-leftovers-fixes-2026-10-30.md) の 39。
調査: [security-leftovers-remaining-2026-10-26.md](../research/done/security-leftovers-remaining-2026-10-26.md) の 39 と、46 の 7z。残りは [security-leftovers-remaining-2026-10-31.md](../research/done/security-leftovers-remaining-2026-10-31.md)。
前の段: [open-research-priority-fixes-2026-10-26.md](open-research-priority-fixes-2026-10-26.md) の段 9 (RAR・SQLite・zstd・7z の見出し)。

## 欠陥

root のバックエンドのプロセスの中で、利用者が置いたファイルの中身を、Rust の解析器が読んでいた。メモリの安全は言語が持つが、論理の欠陥と資源の食い潰しは残る。段 9 は C のものと 7z の見出しだけを出した。残りは次の所。

- 7z の項目の展開 (`archive.rs` の `extract_sevenz_entry`)。前検査 (`sevenz_open`) と crate の読みが、同じファイルを 2 回開いて読むので、間に差し替えられると前検査をすり抜ける (46 の 7z)。
- LHA (`delharc`)・cab・`.icns`・PE のアイコン・ANI のカーソルの読み (`archive.rs`・`thumbnail_maker.rs`・`photo_derivatives.rs`)。
- 利用者の画像を `image` で読む所: サムネイルの生成 (`thumbnail_maker`)・顔の切り出し (`photo_derivatives`)・写真の解析用の縮小 (`photo_index_worker`)・高解像度化の入力 (`user_jobs/upscale`)。

## 直し方

`rag_parse` (`common/parse_run.rs`、呼び手は `common/parse_helper.rs`) に、次の命令を足した。変換用の利用者・空の環境・標準出力と時間と仮想メモリの上限は、段 9 と同じ。

| 命令 | 渡し方 | 答え |
| --- | --- | --- |
| `sevenz-extract` | 写し | 項目のバイト列 (上限 `limit`、固体ブロックの手前の復号は `skip-max` まで) |
| `lha-list`・`cab-list` | 記述子 | 一覧 (`ArchiveListing` の答え) |
| `image-size` | 記述子 | 画像の幅と高さ (ヘッダだけ) |
| `image-decode` | 記述子 | 画素 (RGBA8)、元の EXIF の向き、`--max-edge` で縮めた大きさ |
| `ani-frame`・`pe-icon` | 記述子 | 同じ形の画素 |
| `icns-png` | 記述子 | `icns` crate が書いた PNG (前と同じく、そのままサムネイルになる) |

- **7z は写しで渡す。** helper が自分の作業場所に持つ写しを、前検査も crate の読みも読むので、間に差し替える余地が無い (`handover_for` が、7z と RAR の命令は写し、ほかは記述子と決める。試験 `a_7z_is_read_from_the_helpers_own_copy`)。写しは 1 GiB まで (`COPY_IN_MAX_BYTES`) なので、それより大きい 7z は一覧も展開もできなくなる。
- **画像は画素で返す。** バックエンドは `image` で何も読まない。答えは、4 つの数 (元の幅・高さ、答えの幅・高さ)・向き・アルファの有無・RGBA の画素。アルファの無い画像は、読み戻すときに RGB に戻す (高解像度化がアルファを分けるかどうかを、`color().has_alpha()` で見ているため)。
- **量の上限は保った。** 読み込みは `read_capped` で 256 MiB まで、デコードの上限 (一辺 32K・確保 512 MiB) は `decode_limits` のまま。答えは 6000 万画素までに縮める (RGBA で 240 MB。変換器の標準出力の上限 256 MiB に収まる)。顔の切り出しと高解像度化は、これより大きい原画では縮んだ画像から切り出す (切り出しは比率で持っているので、位置は合う)。
- **誤りの形も前と同じ。** 7z の失敗は `FILE_NOT_FOUND:` と `ARCHIVE_ENTRY_TOO_LARGE`・`ARCHIVE_SKIP_TOO_LARGE` の言葉のまま helper が返す。画像が読めなければ、サムネイルは前と同じく HEIF の確認、ImageMagick の順に落ちる (HEIF の確認は、ファイルの先頭 64 KiB を見る)。
- **バックエンドの中で読む経路は消した。** `extract_sevenz_entry`・`pe_icon::extract_primary_icon`・`ani_cursor::first_frame` を消し、`archive.rs` から `delharc`・`cab`・`sevenz_rust2` の呼びを消した。番人 `libunrar_and_the_preview_are_named_in_the_helpers_files_only` に `delharc::`・`cab::Cabinet`・`icns::`・`sevenz_rust2::BlockDecoder`・PE のアイコンと ANI の読み・`ImageReader::open` を足した。
- **出さなかったもの。** yrs: セッションの状態がバックエンドのメモリにあり、更新のたびに木を持ち続けるので、1 回ごとに子へ渡す形にならない。量の上限と作業量の上限で抑える (残る検査は 46c)。索引ワーカー (利用者 `rag-index`、root でない) の画像のデコード、管理者だけが置くブランディングの画像、ImageMagick・ffmpeg・heif・JxrDecApp が書いた PNG・TIFF の読み戻しも、バックエンドの中のまま。

## 確かめ方

- `cargo test -p fs --lib`: 1572 件通過、失敗は前から落ちる 2 件 (`a_child_cannot_read_the_workers_environment`・`pdftotext_and_soffice_give_the_text_through_the_converter`)。`cargo clippy --workspace --all-targets` に、このコミットで増えた警告は無い (前からある `subtitle_translate.rs` の 1 件だけ)。
- 新しい試験 (`common/parse_helper.rs`・`parse_run.rs`・`pe_icon.rs`・`ani_cursor.rs`): 7z の項目 (中身・上限超過・固体ブロックの手前の上限・無い項目)・LZH の 2 項目と cab の一覧・`.icns`・画像 (縮小・向き・アルファ・読めないファイル・ヘッダだけの大きさ)・画素の上限・PE のアイコン。`downscale_for_analysis` の試験は、ファイルを置いて通るようにした。
- rag-system-dev (root、変換用の利用者あり) で、本物の `rag_parse` を作って同じ試験を流した: `parse_helper`・`parse_run`・`pe_icon`・`ani_cursor`・`archive::`・`downscale_tests`・`thumbnail_maker`・`upscale`・`converter_media` の 60 件が通った (試験の中の `HELPER_RUNS` が、helper を通ったことを確かめる)。落ちた 1 件 (`the_binary_is_outside_the_data_directory`) は、dev の作業場所に `setup/` が無いための前からの失敗で、この変更とは関係がない。
- 7z の差し替え: 7z の命令が写しで渡されることを `handover_for` の試験で確かめた。本物の差し替えを再現する試験は書けていない (写しは helper だけが持つ作業場所にあり、バックエンドの側から触れない作りなので、再現できない)。

## 気づいた別の問題

- **LZH の一覧は、2 つ目の項目で壊れていた。** `delharc::LhaHeader::read` はヘッダだけを読むので、項目の中身を飛ばさないと、2 つ目のヘッダとして 1 つ目の中身を読んで「failed to fill whole buffer」になる。helper に移すときに、`compressed_size` の分を飛ばすようにした (試験 `an_lzh_and_a_cabinet_are_listed_by_the_helper`)。
- `.icns` のサムネイルは、縮小も WebP 化もせず、最大のアイコンの PNG をそのまま返している (前からの挙動。変えていない)。
- 7z の項目の展開は、クライアントが切れても helper が 120 秒の上限まで続く (RAR・zip の zstd と同じ)。以前は切れを見て止めていた。
- 1 GiB を超える 7z は、写しを作れないので扱えなくなった。必要なら、写しの上限を命令ごとに変えるか、大きいものだけ別に扱う。

## 次のセットアップで確かめること

- dev の本物のバックエンド (FUSE に置いたファイル) で、7z の項目の取り出し・`.lzh`・`.cab` の一覧・exe と `.ani` と `.icns` のサムネイルが前と同じに出ること。
