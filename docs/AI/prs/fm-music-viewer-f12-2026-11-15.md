# FM 音源ビューア F12: サーバーの形式表に FM 音源の拡張子と、PMD の曲名などのタグを足した (2026-11-15)

方針: [fm-music-viewer-2026-11-14.md](../plan/done/fm-music-viewer-2026-11-14.md) の F12 (★)・§3.8・§4。前の段: [F1](fm-music-viewer-f1-2026-11-14.md) (フロントの拡張子の表)・[F2d](fm-music-viewer-f2d-2026-11-14.md) (`.m` `.m2` `.mz` の `sniff`・共有への修正)。
**実装・検証まで。コミットは親の指示を待つ** (読むだけのレビュー役が先に見る)。Release・タグ・dev のコンテナ・ホストの設定には触れていない。ほかの人の未コミットの変更 (ステージ済みの削除・追跡外の `apps/ai-router-admin/` など・F2e-3 の `apps/fm-audio/`・`scripts/fm-audio/`) は触っていない。
方針の進捗表の ✅ は付けていない (F12 の行に「実装済み・コミット待ち」)。

## `Kind` の決め: 新しい `Kind::Song` を足した

`Kind::Audio` のままにすると、次の使い手がどれも FM 音源のファイルを**音声として**扱う。使い手を `rg` で全部確かめた (`ExtInfo` の問い合わせの使い手):

| 使い手 | `Audio` だと | `Song` では |
| --- | --- | --- |
| `ExtInfo::thumb()` → `thumbnail_maker` (`Thumb::CoverArt`)・`thumbnail_worker`・`may_have_thumbnail` | ffmpeg にファイルを渡してカバーアートを探す (FM 音源には無く、毎回空振りの ffmpeg) | `None` (サムネイルを作らない。フロントは `FileIcon` のまま) |
| `ExtInfo::av_kind()` → RAG の索引 (`FileClass::Audio`・`takes(Audio) = [Transcription]`)・チャットのメディアのツール (`ai_chat/media_kind.rs`) | **Whisper に曲を聞かせて文字起こしにする** (チップ音楽の「文字起こし」はノイズの文)・チャットの `media_transcript` の対象になる | `None`。索引は `FileClass::Song` (モデルの段なし) |
| `metadata_extractor::probe_for` | `ffprobe` を走らせる (libgme が拾う形式だけ、中身の乏しい答え) | サーバー自前の読み手 (`song_tags`)。ffprobe は走らせない |
| `convert_in` (変換) | 付けなければ入らない | 付けない (どの行にも) |
| `is_text`・`media_kind_for_extension` (写真の表) | 入らない | 入らない |

`audio` の印 (`ExtInfo` のフラグ) で足りるかも考えた。足りない: `Audio` の使い手 (`thumb`・`av_kind`・`probe_for`) は**種類で分かれる `match`** で、フラグを足すと 3 か所で「Audio だが Song ではない」の分岐を足すことになり、次に足す使い手が忘れると Whisper に曲が渡る。種類で分ければ、**足し忘れた使い手は Song を何もしない** (`_ => None`) になる。`Kind::as_str()` は `"song"`。表の整合の試験 `every_row_s_flags_fit_its_kind` は、Song が `thumb()` を持たないことも見る。

## 足した拡張子

`core/src/media_types.rs`:

- **専有 30 行** (`FORMATS`。`song("...")`。`convert()` なし): `ay dmp dro fur gbs gym hes kss m26 m86 mbm mgs mnd mpk nrd nsf nsfe opi opm opx ovi ozi s98 sap spc tfi vgm vgz xgm y12`。フロントの `fileExtensions.ts` の `fmMusic` と**同じ集合** (試験が Rust の表を読んで突き合わせる)。F9〜F11 の拡張子 (`mnd nrd fur opm tfi dmp y12`) もフロントが claim しているのでサーバーも同じに揃えた (その段が「行わない」になったら両方から外す)。
- **共有 3 行** (`SHARED`。名前だけでは何でもなく、先頭のバイトが PMD の並びのときだけ `Song`): `m` `m2` `mz`。サーバーの `sniff` は `rag_core::song_text::looks_like_pmd` で、F2d の `pmdSniff.ts` と同じ検め (先頭 1 バイトが 0/1・11 個のパートのアドレス・音色表・`0x80`・長さ 65535 以下) を Rust で自分で書いた。読む先頭は `PMD_HEAD_BYTES` = 65536 バイト (65535 バイトの曲の全体と、「それより長いファイルは曲ではない」を知る 1 バイト)。
- **共有でも claim しないもの**: `mdx` (Markdown + JSX・MXDRV)・`syx` (DX7 のバンクか MIDI の SysEx) は、サーバー側の `sniff` が無いので**行を作らない** (名前だけで claim しない。F6・F11 が `sniff` を書くときに足す)。`bgm` `dmf` `pmd` `pps` `imf` ほか claim しないと決めたものも行なし。試験が固定する。

`.m` の MATLAB や `.m2` の Macaulay2 の本文は、先頭が 0/1 でないので `classify` が `None` を返し、これまでどおり (サーバーでは何でもない)。サムネイルも索引もメタデータも、これまでと変わらない。

## タグの取り出しの範囲

PMD (`.m` `.m2` `.mz`) の**曲名・作曲者・編曲者・メモの行**だけ。ほかの形式 (MDX・KSS・GME・S98・VGM・FMP の `.m26` `.m86`) は拡張子の行だけで、**読み手は無い** (`song_text::reads_text(拡張子)` が偽。後の段がここに足す口: `PMD_EXTENSIONS` の隣に拡張子を足し、`song_tags::read` の match に枝を足す)。

PMD のヘッダの置き場所 (調査 §9 の未確認の 1 つ) を F2a の `fm98_pmd_text`・98fmplayer の `pmd_get_memo`・実物 (CC0 の `LOFI3.M2` `LOFI5.M2`) で確かめた:

- 先頭 1 バイトはチップ。続くデータ (`data`) の `0x18` に音色表のアドレス (`tone_ptr`)。最初のパートが `0x18` なら音色表もメモも無い。
- 音色表の **4 バイト前に「文字列の表」のアドレス・2 バイト前にフラグ** (`0x40`、または `0x41` 以上 + 次の 1 バイトが `0xfe`)。
- 表は文字列のアドレス (16 ビット) の並びで、アドレス 0 で終わる。先頭に PCM のファイル名が 1 個 (フラグ 0x40・0x41)・2 個 (0x42 以上)・3 個 (0x48 以上) あり、そのあとに**曲名・作曲者・編曲者・メモの行**。実物は両方とも 0x48 で、PCM 名 3 個はどれも空、曲名 `A Day at the Beach`・`Rainy Day`、作曲者・編曲者 `Ian Johnson`。
- 文字列は 0 で終わる Shift_JIS。ファイルの終わりまでに 0 が無いものは捨てる。

結果は rich metadata (`/metadata/rich`) の JSON `{"song_tags": {"format": "pmd", "title", "composer", "arranger", "memo": [...]}}` と、RAG の索引の 1 ユニットになる (下)。ffprobe の `format`・`streams` のキーは使わない。

## パーサの安全 (★)

場所は 2 つ。**配置を読む部分は `rag-core` の `song_text.rs`** (先頭のバイトだけを見て、曲の生のバイト列の行を返す)。**Shift_JIS の復号と文字の絞りは fs の `common/song_tags.rs`** (`encoding_rs` は fs のクレートだけが持つので、rag-core に依存を足さず、ここで分けた)。

- 境界: 読みは全部 `at()`/`get()` を通る (添字で直接読まない)。アドレスは 16 ビットから `usize` に上げてから足す (C の `uint16_t` の巻き戻りは持ち込まない)。
- 上限: 読む先頭 65536 バイト・表の項目 70 個・メモ 64 行・1 行 1024 バイト・復号後 1 行 512 文字・全体 8192 文字。ループは全部定数で止まる (「0 のアドレスで終わる」表も項目数で止める)。文字列の探索は 1 つ 64 KiB まで。
- デコード: 復号できないバイトは**捨てる** (置換文字にしない)。制御文字・書式文字・向きを変える文字 (U+200B〜200F・2028〜202E・2060〜2064・2066〜206F・FEFF・AD・034F・061C・180E・FFF9〜FFFB・E0000〜E007F) を落とし、空白は 1 つの空白にして前後を削る。フロントの `fmSongText.ts` の `isUnprintable` と同じ範囲 + 非推奨の書式文字。
- パニックしない: 配列の添字は `at()`/`get()` を通し、引き算は直前の検め (`tone_ptr < 4` など) の後ろだけ。それでも起きたとき (メタデータのワーカー・索引のワーカーとも) は `spawn_blocking` の中なので、**ブロッキングタスクだけが終わり、プロセスは落ちない** (`describe_file` が `ok()` で「タグなし」に落とす)。
- 巨大なファイル: 先頭の `PMD_HEAD_BYTES` だけを読む (`take`)。65535 バイトを超えるファイルは (エンジンが読み込まないので) 曲ではなくタグも取らない。メモリは 64 KiB と数 KiB。
- 中身の判断はサーバーで 2 回やる (名前→`classify` の `sniff`→`read` が同じ `looks_like_pmd` を再度通す)。名前だけで claim しない。

### 分離 (子プロセス・uid) の判断: プロセスの中で動かす

`rag_parse` (RAR・SQLite・7z・zstd の一覧) と変換用の uid は、**大きな第三者のパーサ**を信用しない入力に向けるためのもの。F12 のパーサは (1) 読むのは先頭の最大 64 KiB、(2) 純粋な Rust・第三者の crate なし (`encoding_rs` は復号の表だけ)、(3) ファイル名やパスを入力から取り出さない・ファイルを開かない・外へ要求を出さない、(4) ループは定数で止まる。攻撃面は `classify` が既に先頭を読んで行っている `abc`・`ts` の `sniff` と同じ種類で、プロセスを分けると、1 ファイルごとの子の起動 (数 ms〜) と一時の置き場 (変換用の uid の割り当て) が、数十バイトを読むだけの仕事の何倍にもなる。**読み手が大きくなったら** (MDX の PDX の解析・S98 のタグ・GME のライブラリなど) `rag_parse` に載せる。この判断は `song_tags.rs` の冒頭のコメントにも書いた。

## 索引・メタデータ・検索の経路 (使い手を確かめた結果)

- **メタデータ (`/metadata/rich`)**: メタデータのワーカー (`media_metadata_event_worker`) が `extraction_does_work` が真のファイルだけ `extract_metadata` を呼ぶ。`probe_for` が `Kind::Song` で `reads_text(拡張子)` のとき `Probe::SongTags` を返す。`.vgm` などの読み手の無い Song は `false` (ファイルを開きもしない)。結果は `inode_rich_metadata` に `{"song_tags": ...}` として保存され、GET は `{state:"ready", metadata:...}` を返す。MATLAB の `.m` も `extraction_does_work` は真だが、`ext_info_at_async` が `None` を返して何も取らない (`.ts` と同じ仕組み)。
- **RAG の索引**: `FileClass::Song` を足した。モデルの段なし (`takes(Song) = []`)。`build_song_modality` が、読み手のある拡張子だけ、バックエンド越しに先頭 `PMD_HEAD_BYTES` を取り、`song_tags::read` でタグが取れたら**パスだけのユニット** (`metadata`・modality `song`・「曲データ: 名前」) に加えて**タグのユニット** (`unit_type`/`search_role` = `song_tags`・本文は `filename:` と `title:`/`composer:`/`arranger:`/`memo:` の行) を作る。字句の索引 (FTS) もベクトルもこのユニットを読む。名前を持つ 1 ユニットは従来どおり `metadata` で、名前の変更の再埋め込みはそれだけを直す (`mod.rs` の `unit_type == "metadata"`)。検索結果の役割の表示に `song_tags` → 「曲の情報」を足した (`search/rag.rs`)。取得に失敗したら、テキストの段と同じに失敗として記録して再試行される。
- **AI が無効なとき**は、索引全体が従来どおり走らない (索引はモデルの行を前提にしている。テキストファイルと同じ扱い)。
- **サイドバーのメタデータの欄は、まだ曲名を出さない**: フロントの `richMetadata.ts` は ffprobe・exiftool のキーしか読まず、`RICH_METADATA_EXTENSIONS` (サーバーの拡張子の写し) に FM の拡張子が無いので問い合わせもしない。出すのは画面側の仕事 (F2c の `FmSongHeader` は曲を読んだエンジンの答えから曲名を出しており、サーバーのタグは使わない)。この段では触っていない。

## 試験

作業ツリーの本体で実行 (作業物は `~/` の下。cargo の枠は `HEAVY_MEM=6G`・`CARGO_BUILD_JOBS=2`。5G だと fs の試験のコンパイルが OOM で落ちた)。

| コマンド | 結果 |
| --- | --- |
| `cargo test --workspace --locked --no-fail-fast` | **fs 1,495 件・rag-core 303 件が通る** (前は約 1,486・約 291。足したのは fs 9・rag-core 12。減っていない。ignored は fs の 2 件で前から) |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` | 通る |
| `cargo check --workspace --bins --locked` | 通る (`Cargo.lock` は変わっていない: 依存を足していない) |
| `python3 -I -m unittest discover -s scripts/tests` | 265 件中、F12 に関わる失敗は 0。失敗・エラーは**同じ作業ツリーで別の子が作業中の `test_fm_audio_ymfm_glue`・`engines.json` の束の検査**だけ (F2e-3 の領分) |
| `scripts/check-doc-links.py` | 689 ファイル・壊れたリンク 0 |
| `scripts/check-code-doc-refs.py` | OK |
| vitest (`--configLoader runner`)・`fmSongRows.test.ts` (新規)・`serverThumbnailExtensions.test.ts`・`fileExtensions.test.ts`・`backendSource` を読む 4 ファイル | 通る (3 ファイル 31 件・4 ファイル 16 件)。eslint もエラーなし。vitest の全件は流していない (Rust の表を読む試験と拡張子の試験だけ) |

足した試験 (`core/src/song_text.rs`・`media_types.rs`・`src/common/song_tags.rs`・`metadata_extractor.rs`・`rag_index_worker/{plan,units}.rs`・フロントの 2 ファイル):

- **実物の 2 曲** (CC0 の `LOFI3.M2`・`LOFI5.M2` を `include_bytes!`): 曲名・作曲者・編曲者が取れる・`looks_like_pmd` が通る。MATLAB・Objective-C・Macaulay2 の本文・UTF-16 (BE) のテキスト・短すぎる・長すぎる (65536 バイト)・先頭が 2 は通らない。
- 作った曲 (`song_with(flag, …)`): フラグ 0x40〜0xff で PCM 名の数が変わっても曲名の位置が合う・空の行は捨てる・フラグ 0x3f は表なし・0xfe が無い 0x41 は表なし・音色表なし (最初のパートが 0x18) は表なし・文字列が終わらないものは捨てる・1 行 1024 バイトで切る・メモは 64 行まで (フラグ 0x40 と 0x48 の両方)・65535 バイトちょうどに伸ばした曲は通り 1 バイト足すと通らない・パートのアドレスが終わりに一致するもの・音色表のアドレス 0〜11。
- **ファズ** (自作の xorshift・決定的。`catch_unwind` は使わず、**パニックすればテストが落ちる**。時間の上限つき): `song_text` は実物の曲の全部の切り詰め (1,988 通り)・乱数のバイト 6,000・実物の曲に 1〜6 バイトの変更 8,000・表の自己参照・終端のアドレス・65535 バイト全部 0x80/0 で約 **16,000 件**。`song_tags` は切り詰め 1,165・乱数 4,000・変更 12,000・長い表と終わらない文字列・Shift_JIS の乱数 3,000 で約 **20,000 件** (どれも「表に届いた曲」が 1,000 件を超えることも見る)。**一時的に 30 倍にして 1 回ずつ**流した (song_text の乱数 180,000 + 変更 240,000・song_tags の乱数 120,000 + 変更 360,000 + Shift_JIS 90,000 = 計約 99 万件): パニック・時間切れ 0 (戻した)。通常の実行は `song_text` 0.16 秒・`song_tags` 0.6 秒。
- メタデータ: `.m`/`.m2`/`.mz` は `Probe::SongTags`・`.vgm` `.s98` `.kss` `.nsf` `.m26` `.mdx` `.syx` は何も無い (ファイルを開かない)・`mp3` は ffprobe のまま。実ファイルの一時コピーに `extract_metadata` を流すと `song_tags` の JSON が出て、ffprobe の `format`・`streams` は無い。MATLAB の `.m` は `None`。
- 表: Song の全行が `convert_in`・写真・テキスト・サムネイル・`av_kind`・変換の表に入らず、**`Content-Type` が audio/ video/ image/ にならない** (`mime_guess` の答えを確かめた)・`m` `m2` `mz` は名前だけでは何でもなく、中身で Song・`mdx` `syx` `bgm` `dmf` `pmd` `pps` `imf` は Song の行なし。
- 索引: 拡張子 `vgm` `s98` `m26` `nsf` は `FileClass::Song` (モデルの段なし・`stage_media` なし)・タグのユニットは `song_tags` の役割と `filename:`・`title:`・`composer:` を持ち、名前を持つ `metadata` ユニットとは別。
- フロント: `fmSongRows.test.ts` が Rust の `song("…")` の行と `SHARED` の `row: song(` を読み、`fileExtensions.ts` の `fmMusic` と**同じ集合**・`fmMusicShared` から `mdx` `syx` を除いたものと同じ、を確かめる。`serverThumbnailExtensions.test.ts` は `SHARED` の行を `m` `m2` `mz` の分だけ期待し、Song が「サムネイルを作る種類」に入らないことを見る。

### 変異 (パーサの境界検査・長さの上限・デコード。1 つずつ入れて該当の試験を流し、戻した)

| 変異 | 結果 |
| --- | --- |
| C1 `looks_like_pmd` の長さの上限 (`> PMD_SONG_MAX`) を外す | 落ちる (`a_song_past_the_engine_s_limit_is_not_one`) |
| C2 フラグ 0x48 の境界を 0x49 に | 落ちる (実物の 2 曲ほか 4 件) |
| C3 メモの行数の上限 (`take(MAX_MEMO_LINES)`) を外す | 落ちる (`what_the_file_cuts_short_is_cut_not_a_failure`) |
| C4 文字列を 1 行の長さで切らない | 落ちる (同上) |
| C5 `tone_ptr < 4` を `< 3` に | **最初は生き残った** (音色表のアドレスが 3 のとき、ヘッダの次のバイトがフラグの検めで先に落とすため)。ヘッダのバイトを細工して「フラグを通したうえでアドレス 0〜11」を試す試験 (`an_address_at_the_edge_is_refused`) を足したら落ちる (引き算の巻き戻りでパニック) |
| F1 `decode_line` の文字数の上限 (`>=`) を `>` に | 落ちる (3 件) |
| F2 `tags_of` の全体の文字数の予算を外す | 落ちる (`the_tags_are_kept_to_their_limits`) |
| F3 `is_unprintable` から U+200B〜200F の範囲を外す | 落ちる (`shift_jis_is_decoded_and_what_hides_text_is_dropped`) |

**8 件とも落ちる (落ちなかったものは最初の C5 だけで、試験を足して直した)。** それ以外の変異は入れていない。

## 見られなかったこと

- **実物の PMD の曲は 2 つだけ** (CC0 の LOFI3・LOFI5。作者が同じ・フラグはどちらも 0x48・pmdc の出力)。フラグ 0x40・0x41・0x42 の曲 (古い PMD・MC の旧版) は 98fmplayer のコード (`pmd_get_memo`) と自作の曲でしか確かめていない。MC が出す `.m2` `.mz`・X68000 版 (チップ 1) の実ファイルは見ていない。
- **サーバー側の `sniff` の誤判定・取りこぼしを実ファイルの束で測っていない**。ロジックは F2d の `pmdSniff.ts` と同じで、F2d は MATLAB・Objective-C のテキストで誤判定が 0 だったと記録している (`sniff-measure.mjs`)。この段の試験は、短い MATLAB・Objective-C・Macaulay2 の文と UTF-16 だけ。
- **dev のサーバーでの通し** (ファイルを置く → メタデータのワーカーが `inode_rich_metadata` に書く → `/metadata/rich` が答える・索引のワーカーが Qdrant に点を書き全文検索に出る) は実行していない。部品ごと (`extract_metadata` を実ファイルの一時コピーに・ユニットの形・`FileClass`) の試験までで、HTTP と Qdrant・埋め込みのサーバーを通した確認は無い。
- 古い PC-98 の NEC 拡張の外字 (Shift_JIS の私用領域) は `encoding_rs` の `SHIFT_JIS` (Windows-31J) の答えのまま (化けたものは文字化けとして残るか捨てられる)。
- 1 ファイルごとに先頭 64 KiB を読む費用は測っていない (`.m` が大量にある木を、メタデータのワーカーと索引が 1 ファイル 1 回ずつ読む。`abc` の `sniff` が 64 KiB を読むのと同じ型)。
- ASan・`cargo fmt` は流していない。サイドバーに曲名を出す画面 (上) は作っていない。

## 後の段への引き継ぎ

- **動作の変化**: `.opm` (VOPM の音色のテキスト)・`.dmp` (Windows のクラッシュダンプでもある) など F9〜F11 の拡張子は、これまで「行なし」だったのが Song になる。索引はどちらも名前だけのユニット (変わらない)。`get_media_metadata` の問い合わせが 1 回減るだけ。
- 形式を足す段 (F3 の FMP の `.opi/.ovi/.ozi`・`.m26/.m86`、F5 の S98・VGM、F6 の MDX、F7 の KSS) は、**拡張子の行は既にある**。タグを取るなら: (1) `song_text` に配置を読む関数 (生の行) を足す、(2) `PMD_EXTENSIONS` の隣に拡張子の定数を足し `reads_text` に加える、(3) `song_tags::read` の match に枝を足す。`probe_for`・`FileClass::Song`・索引のユニット・`/metadata/rich` は自動でその拡張子を拾う。
- **MDX・DX7 の `.syx`** は `SHARED` に行が無い。F6・F11 が、サーバーの `sniff` (`song_text` の `looks_like_mdx` など) を書いて `SHARED` に足す。フロントの試験 (`fmSongRows.test.ts`) の `NOT_YET_SNIFFED` から外す。
- 形式ごとの Shift_JIS の復号は `song_tags::decode_line` を使う (S98・MDX の曲名も Shift_JIS)。
- サイドバーに曲名を出すなら、`RICH_METADATA_EXTENSIONS` と `describeRichMetadata` に `song_tags` を足す (F13 か別の段)。
