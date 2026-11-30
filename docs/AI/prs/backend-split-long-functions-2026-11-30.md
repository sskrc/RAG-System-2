# 長い関数を段ごとの関数に分ける (2026-11-30)

Issue #13 の S8 (最後の段)。段と決めは `backend-large-file-split-2026-11-24.md` (plan)。振る舞いは変えていない。
分けるだけの段で、直しは混ぜていない。もとからある項目の名前も変えていない。

plan の S8 の行の 6 つの長い関数を、段落ごとに名前のある関数にした。元の関数は段を順に呼ぶ短い並びになる。
1 つの関数を 1 つのコミットにした (確かめてからコミットし、push してから次へ)。手は S2 (`run_tool`) と S4
(`search_units`・`search_units_boolean`) と同じ。

共通の決め:

- 段の関数は、元の関数と同じファイルの私的な `fn` にし、元の関数のすぐ後ろに呼ぶ順で並べた。各段の頭に `///` を付けた。
- 段の中の早い `return` は、段の戻りの値 (`bool`・`Option`) にして、元の `return` は呼ぶ側に残した。どの `return` がどの値に
  なったかは各節に書いた。
- 何度も出てくる塊 (失敗のログと要約の知らせの組ほか) は、段の中にそのまま置いた。1 つの関数にまとめるのは移動でなく
  直し (重複の除き) になり、同じ中身の段を 2 つ作ると `duplicate_functions::no_function_body_is_written_twice` に当たる。
- 行の数は宣言から閉じの `}` まで (`///` は数えない)。元の数も同じ数え方。plan の数は 11-24 に数えたもので、`finalize_units` は
  その後の Issue #10 の直し (`788bba21`、古い点を消せなかったときの警告 2 つ) で 318 行から 328 行になっていた。
  `generate_thumbnail_data` の 279 行は、いまの `render_upright` の 269 行にあたる (3 の節)。ほかの 4 つは plan の数と同じ。

確かめ方 (どの関数も同じ):

- `fn|struct|enum|const|static|type|trait|mod` の名前: 元のファイルの名前は全部残り、増えたのは段の関数だけ。
- 文の突き合わせ: 左右の空白を除き、空行を除いた行の多重集合を、元の関数と「新しい関数 + 段の関数」で比べる
  (コードとコメントを分けて)。差は各節に全部書いた。コメントの行の差は、どの関数でも無い (移っただけ)。
- 関数と段の関数の外の行 (空行を除く) は、元のファイルと 1 行も違わない。
- `cargo clippy --workspace --all-targets -- -D warnings` と、触ったクレートの試験 (下)。

| # | 関数 | 前 | 後 | 段の関数 | コミット |
| --- | --- | --- | --- | --- | --- |
| 1 | `rag_index_worker/ingestion.rs` `finalize_units` | 328 | 32 | 11 | `57ec7a27` |
| 2 | `core/src/music_score/parse.rs` `parse_tune` | 281 | 135 | 6 | `5652fb99` |
| 3 | `common/thumbnail_maker.rs` `render_upright` (plan の `generate_thumbnail_data`) | 269 | 72 | 10 | `a3a767e4` |
| 4 | `rag_index_worker/mod.rs` `run` | 263 | 130 | 7 | `c90fe4f6` |
| 5 | `stores/photo_store/similarity.rs` `refresh_similarity_for_asset` | 221 | 94 | 3 | `6e94d121` |
| 6 | `chat/harness/src/turn_loop.rs` `run_turn_over` | 219 | 136 | 7 | `4f5efff7` |

## 1. `workers/rag_index_worker/ingestion.rs` の `finalize_units`

328 行が 32 行になった。モダリティごとの道が合流した後の、埋め込み・点の作り・Qdrant への書き込み・要約の知らせ。

| 段の関数 | 行 | 元の段落 |
| --- | --- | --- |
| `skip_empty_file` | 35 | 単位が 0 個: 古い点を消し、`SKIPPED` と空の完了を知らせる |
| `add_name_unit` | 14 | ファイルの名前を持つ単位 (`metadata`) が無ければ頭に足す |
| `unit_types_of` | 7 | 単位の種類ごとの数 (`EMBED` と `COMPLETE` のログの値) |
| `announce_embedding` | 42 | `generating` の知らせと `EMBED` のログ |
| `embed_units` | 85 | 埋め込みの入力を作って埋め込み、数の食い違いを確かめる |
| `unit_points` | 28 | 点 (`id`・`vector`・`payload`) を作る |
| `drop_if_file_was_deleted` | 35 | 書く前にファイルが消えていないかを確かめ、消えていれば点を消す |
| `upsert_unit_points` | 72 | `UPSERT`・`replace_file_points`・`UPSERT_DONE` |
| `write_unit_words` | 17 | 字句の検索の言葉 (`write_lexical`) |
| `final_summary_of` | 18 | ファイルの要約 (単位の要約をつなぐ、無ければ頭の 500 字、それも無ければ `Indexed.`) |
| `report_completed` | 46 | `completed` の知らせと `COMPLETE` のログ |

`return` の行き先:

- 単位が 0 個の `return true` は、呼ぶ側の `if units.is_empty() { skip_empty_file(…).await; return true; }` に残した。
- 埋め込みの 3 つの `return false` (場所を待つ・失敗・数の食い違い) は `embed_units` の `return None` にし、呼ぶ側が
  `let Some(embeddings) = … else { return false; };`。
- ファイルが消えていたときの `return true` は `drop_if_file_was_deleted` の `true` にし、呼ぶ側が `return true`。
- 書き込みと字句の失敗の `return false` は、`upsert_unit_points`・`write_unit_words` の `false` にし、呼ぶ側が `return false`。

段の関数は `IngestionContext` を `ctx` で受け、元の関数の頭にあった分解 (`let IngestionContext { … } = *ctx;`) を、使う欄だけで
各段の頭に写した (S2 の束縛の写しと同じ)。`&str` が並ぶ欄をばらばらの引数にすると、構造体の `///` が言う入れ替えの
誤りを招くため。埋め込みの待ちの腕は `ctx.waits_for_room` を元のまま読む。

呼ぶ順と `await` の順は変わらない。`embedding_inputs` の組み立ては、前も後も `EMBED` のログの後、`embed_texts` の直前。
`now` (点の時刻) は、前も後も数の確かめの後、`resolve_virtual_metadata` の前に取る。

元の関数の段落のうち、字句の言葉の書き込み (5 行) は呼ぶ側に残してもよい大きさだが、`ctx` の分解を呼ぶ側に残さずに済むよう
段にした。残したものは無い。

文の突き合わせで、移動でない差は次のものだけだった。ロジックの文の増減は無い。

- 段の関数の宣言・引数・戻りの型・`}`、呼ぶ行、段の最後の値 (`Some(embeddings)`・`points`・`unit_types`・`final_summary`・
  `true`・`false`)、`return false` を `return None` にした 3 か所 (上)。
- 元の関数の頭の分解 1 つを、段ごとの分解 9 つ (`unit_types_of`・`final_summary_of` のほかの段の頭の `let IngestionContext { … } = *ctx;`) にした。呼ぶ側には分解が無い。
- 受け取りを借用にしたための `&` の外し: `for unit in &units` → `for unit in units`、`replace_file_points(file_uuid, &points)` →
  `(file_uuid, points)`、`write_lexical(backend, file_uuid, &units)` → `(…, units)`、`trim_for_payload(&final_summary, 1000)` →
  `trim_for_payload(final_summary, 1000)` (受け取りが `&str` で、clippy の `needless_borrow`)。
  `serde_json::to_string(&unit_types)` は `unit_types` が `&BTreeMap` になったので `&&BTreeMap` を渡すが、同じ文字になる
  (clippy も通る) ので字を変えていない。

番人: 関数の名前 `finalize_units` を読む走査は無い (呼ぶのは `process_ingestion` と試験 `window_wait_tests` の `index_a_file`)。
段の関数の名前 11 個は、クレートのほかのどこにも無い (fs・core・contract・chat で数えて 0。初めの名前 `upsert_points` は
ほかにあったので `upsert_unit_points` にした)。このファイルに環境変数の読みも `println!`・`eprintln!` も無い。
`core/src/http.rs` の AI のクライアントの表は `rag_index_worker/mod.rs` などの道で、このファイルは名指さない。

確かめたこと:

- 名前: 元の名前は全部残り、増えたのは段の関数 11 個だけ。関数の外の行は元と同じ。
- clippy: 0 件 (初めは `trim_for_payload(&final_summary, …)` が `needless_borrow` で 1 件。上のとおり `&` を外した)。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。分ける前と同じ数。`finalize_units` を
  直に呼ぶ `window_wait_tests` の 5 件 (窓を待つ・キューへ返す・失敗にする・トークンを断られる・止める) も通る。

## 2. `core/src/music_score/parse.rs` の `parse_tune` (rag-core)

281 行が 135 行になった。ABC の譜面を読む関数で、頭 (8 行) を読んだ後、`% 名前` の節と `V: Vocal`・`V: Ins` の組を
1 組ずつ読み、最後に 2 つの声が合っているかを確かめる。

| 段の関数 | 行 | 元の段落 |
| --- | --- | --- |
| `section_label` | 8 | 組の前の `% 名前` の行 (最後のものが節の名前) |
| `read_voice_fields` | 44 | 声の `V:` の後の `M:`・`K:` の行 (拍子と調、重なりは問題) |
| `music_line_bars` | 40 | 音楽の行を小節に切る (`Zn` の全休符を n 小節に広げ、空の小節は問題)、1〜4 小節の確かめ |
| `read_bars` | 47 | 小節を 1 つずつ `parse_bar` で読む (長すぎる譜面・読めない小節・`Ins` の和音) |
| `check_group_counts` | 17 | 組の後: 2 つの声の小節の数が同じか |
| `check_voices_agree` | 35 | 譜面が全部読めたとき: 開いたままのタイ・拍子の格子・調の変わり目が 2 つの声で同じか |

呼ぶ側に残したもの (分けると制御の流れが変わるもの):

- 組の外の `while` (`'groups`) と、声の `for`。声の `for` の中にある `break 'groups` 2 つ (`V:` の行が無い・音楽の行が無い) と
  `continue` 1 つ (行の終わりが `|` でない) は、ラベル付きの `break` と `continue` なので、その `if` ごと呼ぶ側に残した。
  声ごとの処理をまるごと 1 つの段にすると、`cursor`・`states`・`music_lines`・`counts`・`uncertain`・`bar_failed`・`problems`・
  `lines`・`group`・`unit_ticks` の 10 個を渡し、3 通りの抜け方を列挙型で返すことになり、読みやすくならない。
- 頭の確かめ (行が 12 未満・`read_header`) と `Score` を作る最後、節の `match` (4 行)。

`return`・`break` の行き先:

- `read_bars` の中の `complete = false; break 'groups;` (譜面が長すぎる) は、`read_bars` の `return false` にし、呼ぶ側が
  `if !read_bars(…) { complete = false; break 'groups; }`。`false` を返すのはこの 1 か所だけで、ループを最後まで回ると `true`。
- ほかの段に早い抜けは無い。

段の間で共有する可変の値は `&mut` で渡した: `cursor` (`section_label`・`read_voice_fields`。中では `*cursor`)、`uncertain`
(`music_line_bars`)、`bar_failed` (`read_bars`)、`grid_broken` (`check_group_counts`)、`problems` (全部)。値で返して代入し直す形に
しなかったのは、文の並びを元のまま保つため (`uncertain |= empty` は 1〜4 小節の確かめの前のまま)。

文の突き合わせで、移動でない差は次のものだけだった。ロジックの文の増減は無い。

- 段の関数の宣言・引数・戻りの型・`}`、呼ぶ行、段の最後の値 (`label`・`bars`・`true`)、上の `return false`。
- `&mut` で受けたための `*` の付け足し: `cursor` (`while` の条件 2 つ・`label =` と `let line =` の `lines[cursor]`・`Some(cursor)` 3 つ・`cursor += 1` 2 つ)、
  `*uncertain |= empty`、`*bar_failed = true`、`*grid_broken = true` (2 つ)。
- 組の番号 `group` は、元の関数で型の手がかりが無く `i32` に決まっていた (`let mut group = 0;`・`group += 1`・`group == 1`・
  `format!`)。段の引数も `group: i32` にし、型を変えていない。
- `check_voices_agree` の `[(Voice::Vocal, &vocal), (Voice::Ins, &ins)]` は、`vocal`・`ins` が `&VoiceState` になったので
  `&&VoiceState` の組になるが、読むのはフィールドだけで同じ値になる (clippy も通る) ので字を変えていない。

番人: `parse_tune` の名前や中身を読む走査は無い (呼ぶのは `music_score::parse`・`rewrite.rs`・`import/mod.rs` と試験)。
段の関数の名前 6 個は、クレートのほかのどこにも無い。このファイルに環境変数の読みも `println!`・`eprintln!` も無い。

確かめたこと:

- 名前: 元の名前は全部残り、増えたのは段の関数 6 個だけ。関数の外の行は元と同じ。
- clippy: 0 件。
- `cargo test -p rag-core --lib`: 330 件が通る (分ける前と同じ数。`music_score::parse::tests` の 3 つの公式の例・タイ・拍子の
  変わり目・読めないものを全部問題にする試験ほかを含む)。
- `cargo test -p fs --lib` (fs は rag-core を使う): 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。

## 3. `common/thumbnail_maker.rs` の `render_upright` (plan の `generate_thumbnail_data`)

plan の `generate_thumbnail_data` (279 行) は、11-24 のサムネイルの正方形化 (`efccd41b`) で中身が `render_upright` に移り、
いまの `generate_*` の 3 つ (`generate_thumbnails`・`generate_square_thumbnail`・`generate_whole_thumbnail_data`) は
`spawn_blocking` で `render_upright` を呼ぶだけの数行になっている。分けたのは、その長い中身の `render_upright` (269 行)。
72 行になった。ファイルの種類ごとに、サムネイルの元の絵 (または PNG のバイト) を作る関数。

| 段の関数 | 行 | 元の段落 |
| --- | --- | --- |
| `make_3d_placeholder` | 68 | 3D の形式の代わりの絵 (グラデーションに立方体の線)。元は関数の頭の同じ名前のクロージャ |
| `program_icon` | 14 | Windows のプログラムのアイコン (`Thumb::Icon`) |
| `video_frame_png` | 14 | 録画のポスターの 1 コマ、無ければ音声だけの入れ物のカバーアート |
| `cover_art_png` | 13 | 音声のカバーアート |
| `ani_frame_png` | 14 | アニメーションカーソル (ANI) の 1 コマを PNG に |
| `heic_png` | 13 | HEIC の主画像 |
| `jxr_png` | 13 | JPEG XR の主画像 |
| `svg_png` | 10 | SVG を描く |
| `imagemagick_png` | 53 | ImageMagick で PNG に (読めないとき `apng`・`avif` は ffmpeg で) |
| `upright_raster` | 24 | バイトを絵にし、向きの印 (Orientation) を当てる |

呼ぶ側に残したもの: 種類の判定 (`ext_info_at`・`thumb`)、形式の旗 (`is_video` ほか 14 個の `let`)、`raw_data` の `if`/`else if` の
並び、その中の 3 行以下の腕 3 つ (`icns`・3D の `return make_3d_placeholder()`・利用者の絵の `decode_user_picture`)。
旗の `let` は `imagemagick_png` に渡すもの (`is_xbm`・`is_xpm`・`is_xcf`・`needs_first_frame`・`needs_ffmpeg_image_fallback`) も
含めて元の位置のまま残し、引数で渡した (段の中へ移すと文の順が変わるため)。そのため `imagemagick_png` の引数は 7 個になる (clippy の
`too_many_arguments` はワークスペースの `Cargo.toml` で切ってある)。

`return` の行き先:

- 腕の中の `return None` と `?` は、バイトを作る段 (`Option<Vec<u8>>` を返す) の中でそのまま `None` を返し、呼ぶ側の腕が
  `段(…)?` で `render_upright` の `None` にする。前は腕から直に `render_upright` を抜けていた。返す値は同じ。
- 腕の値 (`frame`・`output.stdout`・`buf.into_inner()`・`bytes`・`png`・`fallback.stdout`) は、段の最後で `Some(…)` に包んだ。
- アイコンの腕の `return Some(Raster { … })` は `program_icon` の最後の値にし、呼ぶ側が `return program_icon(&read_path_buf);`。
- 段の最後の位置に来た `return None;` 4 つ (`heic_png`・`jxr_png`・`svg_png` の `Err` の腕、`imagemagick_png` の最後の `else`) は
  `None` にした (clippy の `needless_return`)。
- `video_frame_png` の代わりの道は、元の `….map(|o| o.stdout)?` を `….map(|o| o.stdout)` にした。`Some(x?)` は clippy の
  `needless_question_mark` に当たり、どちらも同じ `Option` になる。

ほかの移動でない差 (ロジックの文の増減は無い):

- 段の関数の宣言・引数・戻りの型・`}`、呼ぶ行。
- `make_3d_placeholder` はクロージャ (`let make_3d_placeholder = || -> Option<Raster> { … };`) から同じ名前の私的な `fn` にした。
  何も捕まえていないクロージャで、呼ぶのは 3D の腕の 1 か所だけ。中の線を引くクロージャ `line` (`size` を捕まえる) はそのまま。
- `use image::{Rgba, RgbaImage};` は `make_3d_placeholder` へ、`use image::ImageFormat;` は `ani_frame_png` へ移した (使う場所)。
- 受け取りを `&Path`・`&str`・`&[u8]` にしたための `&` の外し: `&read_path_buf` → `read_path_buf` (段の中の 12 か所)、
  `&ext_string` → `ext_string` (4 か所)、`&raw_data` → `raw_data` (2 か所)。
- 元の `render_upright` の中身は字下げが 8 だった (`spawn_blocking` のクロージャの中にあったころの名残)。残した部分も段の関数も 4 にした。

番人: `render_upright` の名前や中身を読む走査は無い。外から呼ばれるのは `generate_*` の 3 つで、名前も型も変えていない。
段の関数の名前 10 個は、クレートのほかのどこにも無い (`make_3d_placeholder` はこのファイルの元のクロージャの名前だけ)。
ffmpeg と ImageMagick を起こす道 (`run_thumbnail_ffmpeg`・`run_thumbnail_imagemagick`) と補助 (`parse_helper`) の呼び出しは
同じファイルの中で、数も変わらない (プログラムを起こす新しい呼び出しは無い)。環境変数を読む `configured_thumbnail_ffmpeg_hwaccel` は
触っていない。このファイルに `println!`・`eprintln!` は無い。

確かめたこと:

- 名前: 元の名前は全部残り、増えたのは段の関数 10 個だけ (`make_3d_placeholder` は元はクロージャの `let` で、名前の集合には
  入っていなかった)。関数の外の行は元と同じ。
- clippy: 0 件。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。このファイルの `video_poster_tests`、
  `generate_whole_thumbnail_data` を呼ぶ `common::thumbnail` と `common::converter_media_tests` の試験 (録画・PPM・巨大な PNG ほか) を含む。

## 4. `workers/rag_index_worker/mod.rs` の `run`

263 行が 130 行になった。索引のワーカーの入口で、起動の支度の後、消す・名前を変える・索引の親・段 (モデルごと) の
キューを回り続けるループ。

| 段の関数 | 行 | 元の段落 |
| --- | --- | --- |
| `reset_worker_at_start` | 16 | 前の自分が持っていたタスクを返してもらう (30 回まで 2 秒おきに) |
| `give_back_on_stop` | 22 | 止める求めで、持っているものを返して終わるタスクを起こす |
| `drain_deletions` | 20 | 消すキューを空になるまで |
| `take_repaths` | 16 | 名前を変えるキューを 1 回分 (`REPATH_PER_TURN` まで)。埋まっていたら `true` |
| `claim_index_batch` | 9 | 索引の親のキューを 1 回取る |
| `coordinate_batch` | 31 | 取った親を 1 つずつ振り分けるか仕上げる (埋め込みの場所が無ければ残りを返す) |
| `wait_while_idle` | 36 | 何も進まなかった回の待ち |

呼ぶ側に残したもの:

- 起動の支度の頭 (`clear_work_dir`・`from_env`・`use_backend_gate`・`BackendClient::new`・埋め込みと Qdrant の支度)。
  下の番人が `run` の中に `use_backend_gate(` と `BackendClient::new(config.internal_api_url` を探すため、ここは動かさなかった
  (どのみち順に並ぶ文で、段に分けても読みやすくならない)。
- ループの頭の設定の読み直し (7 行): ループの 2 つの値 (`remote_flags`・`last_remote_refresh`) に書き直すので、段にすると
  `&mut` を 2 つ渡して `*` を付けるだけになる。
- `progressed`・`batch_limit` の計算、`close_idle`、段 (モデルごと) の `dispatch` (4 行)。
- 段が走っている間の `continue` (`stages.busy()`) は、ループの `continue` なので呼ぶ側に。
- 索引の親の `LeaseKeeper` (`let _leases = …`) は呼ぶ側の `if` の中に残し、`coordinate_batch` はその後に呼ぶ。リースを守る
  間 (`if` の終わりまで) は前と同じ。

`return`・`break`・`continue` の行き先: 段の中の `break` は、どれも段の中のループ (`reset_worker_at_start` の `for`、
`drain_deletions` の `loop`、`coordinate_batch` の `for`) を抜けるもので、前と同じループを抜ける。`run` の `?` 2 つ
(`from_env`・`ensure_collection`) と `continue` は呼ぶ側に残した。段の中に `return` は無い。

形の決め:

- **関数の中の `const` 4 つ (`TASK_LEASE_SECONDS`・`DELETE_LEASE_SECONDS`・`IDLE_POLL_SECONDS`・`IDLE_WAIT_SECONDS`) を、
  `run` の真上 (`REPATH_PER_TURN`・`DELETE_BATCH` の後) に、コメントごと移した。** 段の関数から見えるようにするため。
  値も名前も変えていない。モジュールの私的な定数で、`photo_index_worker.rs` にある同じ名前の `TASK_LEASE_SECONDS` (関数の中) とは
  別のモジュール。子の片 (`use super::*`) に同じ名前は無い。
- `give_back_on_stop` は、元の `{ … }` の塊 (クローンを `tokio::spawn` に渡すための塊) の中身で、関数そのものが塊の役をするので
  塊の `{`・`}` を外した。`let worker_id = worker_id.clone();` は、受け取りが `&str` になったので `worker_id.to_string()` にした
  (`async move` に渡す同じ `String`)。

文の突き合わせで、移動でない差は上のもののほか、次のものだけだった。ロジックの文の増減は無い。

- 段の関数の宣言・引数・`}`、呼ぶ行。
- 受け取りを借用にしたための `&` の外し: `claim_now(&backend, …, &worker_id, …)` 3 つ、`process_deletion(&backend, &qdrant, …)`、
  `process_repath(&config, &backend, &qdrant, …)`、`settle(&backend, …)` 3 つ、`release_batch(&backend, …)`、
  `coordinate_or_finalize(&config, &backend, &qdrant, task, &remote_flags)`、`backend.reset_worker(&worker_id)` (起動のとき)。

番人:

- **`the_full_token_is_sent_only_after_the_listener_is_checked` (同じファイルの試験)**: `mod.rs` の文字から
  `pub async fn run()` を探し、そこから最初の `\n}\n` までを `run` の中身として読み、その中の `use_backend_gate(…);` に
  `Some(crate::common::loopback_owner::BACKEND_UID)` が、`BackendClient::new(config.internal_api_url…;` に
  `.requiring_listener_owner(crate::common::loopback_owner::BACKEND_UID)` があるかを確かめる (SE-80: 全部の鍵を持つトークンを、
  聞き手の uid を確かめる前に送らない)。探す 2 つの文は `run` の中に残したので、番人は変えずに意味を保つ。番人の切り方を Python で
  写して分ける前と後の文字にかけ、どちらも 2 つとも見つかって当たることを確かめた (`run` として読む行は 262 行から 129 行になった)。
  段の関数は `run` の後ろにあり、`run` の中身の切り方に入らない。
- `only_run_takes_the_client_with_the_full_token`: このディレクトリの各ファイルで `clients.backend` を数え、`mod.rs` だけ 2 つを許す。
  2 つとも `run` の中のまま (数は 2)。
- `the_rust_bodies_of_private_pid_units_catch_sigterm`: `mod.rs` に `process::stop_requested()` があるか。`give_back_on_stop` に移ったが
  同じ `mod.rs` の中。
- `core/src/http.rs` の AI のクライアントの表 (`AI_SERVICE_FILES`・`NO_REPLY_READ`) は `mod.rs` を名指す。ファイルは変わらず、
  `clients.ai` を使う行は増えていない。
- 段の関数の名前 7 個は、クレートのほかのどこにも無い。

確かめたこと:

- 名前: 元の名前は全部残り、増えたのは段の関数 7 個だけ。関数と段の関数の外の行で元と違うのは、移した `const` 4 つと
  そのコメントだけ。
- clippy: 0 件。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。上の 3 つの番人を含む。

## 5. `stores/photo_store/similarity.rs` の `refresh_similarity_for_asset`

221 行が 94 行になった。写真 1 枚について、同じ持ち主の同じ時間帯の写真から近い写しを探し、近い写しのグループ
(`pending`) を作り直す関数。呼ぶ側 (`refresh_similarity_for_asset_by_id`・`maintain_similarity_groups`) が開いた書き込みの
トランザクション (`begin_write`) の中で、`&tx` を `conn` として受けて走る。

| 段の関数 | 行 | 元の段落 |
| --- | --- | --- |
| `add_near_candidates` | 80 | 候補の SQL を組み (時間の窓・持ち主・近い順に 200)、行ごとに縦横比・同じモデルの埋め込み・知覚ハッシュで点を付けて `candidates` に足す |
| `existing_pending_groups` | 33 | 新しいメンバーのどれかを持つ `pending` の近い写しのグループと、そのメンバー |
| `write_similarity_group` | 57 | 新しいグループを書く (同じ `group_key` を消し、グループと、基の写真・候補の項目を入れる)。その id |

**トランザクションと書き手 (SQLite の書き込みは `writer()` の 1 本と `begin_write` のトランザクションを通す、の不変条件)**: 段の関数はどれも呼ぶ側と同じ `conn: &Connection`
(呼ぶ側のトランザクション) を受け、自分でトランザクションも接続も開かない。読み書きの文の順は元のまま
(現在の行を読む → 自分の `pending` を消す → 持ち主を読む → 候補を読む → 既存のグループを読む → 包まれていれば返す /
包むものを消す → 同じ鍵を消す → グループを入れる → 項目を入れる)。1 つのトランザクションを 2 つに分けたところも、文を
トランザクションの外へ出したところも無い。

呼ぶ側に残したもの:

- 現在の写真の行を読む `query_row` (26 行)。段にすると、返す 6 つの `Option` の組の型を戻りの型に書き出すか、型の別名
  (新しい項目) を足すことになるため。直後の `delete_pending_similarity_groups_for_asset` と `let … else { return Ok(None) }` も
  呼ぶ側。
- 持ち主を読む `let Some(owner) = … else { return Ok(None) }`、`candidates` が空のときの `return Ok(None)`、上位 20 の切り出しと
  `member_ids` (4 行)。
- 既存のグループに包まれていれば `return Ok(Some(*existing_id))` する `if let` と、新しいメンバーに包まれる既存のグループを消す
  `for` (8 行)。早い `return` を持つ段落と、そのすぐ後の書き込みで、段にすると戻りの値を作り直すことになる。

`return` の行き先: 段の中に早い `return` は無い。`?` は段の `rusqlite::Result` を通って、呼ぶ側の `?` で前と同じく
`rusqlite::Error` を返す。`add_near_candidates` の中の `continue` 2 つは段の中の `for` のもの。

ほかの移動でない差 (ロジックの文の増減は無い):

- 段の関数の宣言・引数・戻りの型・`}`、呼ぶ行、段の最後の値 (`Ok(())`・`Ok(existing_groups)`・`Ok(group_id)`)。
  呼ぶ側の最後の `Ok(Some(group_id))` は元のまま。
- 既存のグループの表は、元は呼ぶ側の `let mut existing_groups … ; { … }` (塊は文を早く閉じるため) だった。段に塊ごと写し、
  呼ぶ側は `let existing_groups = existing_pending_groups(…)?;` (書き換えないので `mut` は無い)。
- 候補を読む文 (`stmt`) の生きる範囲: 元は関数の終わりまで生きていたが、いまは `add_near_candidates` の終わりで閉じる
  (その後の既存のグループの読み・DELETE・INSERT より前)。同じ接続の同じトランザクションの中で、行は読み終えてから閉じる
  ので、読み書きの中身と順は変わらない。既存のグループを読む文は、元も塊の終わりで閉じていた (段の中でも同じ)。
- 受け取りを借用にしたための差: `perceptual_similarity_score(&phash, …)` → `(phash, …)`、`perceptual_hash_key(&phash)` →
  `(phash)`、`candidate_model == embedding_model` → `candidate_model == *embedding_model` (`embedding_model` が
  `&Option<String>` になったので)。`match (&image_embedding, …)` は `&&Option<Vec<f32>>` になるが、型の合わせで同じ `left` に
  なる (clippy も通る) ので字を変えていない。

番人: `refresh_similarity_for_asset` の名前や中身を読む走査は無い (呼ぶのは同じファイルの 2 か所)。`photo_store` のファイルを
道で読む番人も無い。段の関数の名前 3 個は、クレートのほかのどこにも無い。このファイルに環境変数の読みも `println!`・`eprintln!`
も無い。

確かめたこと:

- 名前: 元の名前は全部残り、増えたのは段の関数 3 個だけ。関数の外の行は元と同じ。
- clippy: 0 件。
- `cargo test -p fs --lib`: 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。`photo_store` の近い写しの試験
  (鏡写しの 2 つのグループを作らない・1 人の持ち主の写真だけ・2 つのモデルではグループにしない・見直しが収まる ほか) を含む。

## 6. `chat/harness/src/turn_loop.rs` の `run_turn_over` (ai-harness)

219 行が 136 行になった。チャットの 1 ターンのループ: 道具とシステムの文を決め、モデルに読ませる会話を組み、手順
(`AgentLoop`) を回し、ターンの結果 (`TurnOutcome`) を返す。11-28 の変更 (`706780e8`、定期実行の無人のモード) は試験の
`ApprovalPolicy` の欄を足しただけで、この関数の中は変わっていない。

| 段の関数 | 行 | 元の段落 |
| --- | --- | --- |
| `turn_tools` | 18 | ターンの道具 (質問の道具は方針が出すときだけ、答えたカードの道具を読み込む) |
| `push_system_and_history` | 33 | 毎回送る分の見積もり、窓に入る前のターン、システムの文とその後の履歴、答えたカードのやりとり。履歴の数を返す |
| `push_user_messages` | 23 | 会話のファイルの注記・選んだファイルの注記・利用者の文 (絵があれば絵も) |
| `turn_session_state` | 27 | 画面が答えと描くもの (`ChatSessionState`) の始まり |
| `failed_outcome` | 17 | モデルに聞けなかった: 流した下書きを戻し、誤りの文だけで終わる |
| `waiting_outcome` | 35 | ポリシーが今は動かさないカードができた: カードを登録して見せ、利用者のクリックを待って終わる |
| `finished_outcome` | 23 | 手順が答え・止まる・使い切るで終わった後の結果 |

呼ぶ側に残したもの:

- `TurnInput` の分解と、閉じの守り (`_closing`)。`_closing` はターンの終わりまで (どの `return` の後も) 落ちない
  ように呼ぶ側の局所変数のまま。
- 道具の一覧・システムの文の選び (5 行)・`added_from`・`max_agent_steps`。
- 要求の記録 (`log_chat_trace` の 1 文、19 行): 12 個の値を 10 個の局所変数から作る 1 つの呼び出しで、段にしても引数の
  並べ替えになるだけ。
- `AgentLoop::new` (1 文)。
- 手順のループ (`while`) と、その中の `steer` の取り込み・`Next`・`Answer`・`Stopped` の腕。`Answer` と `Stopped` の腕は
  ループの `break` と `step += 1` を持つので、`if`/`match` ごと呼ぶ側に残した。

`return`・`break` の行き先:

- `Failed` の腕と `Pending` の腕は、元はその場で `TurnOutcome` を組んで `return` していた。腕の中身を `failed_outcome`・
  `waiting_outcome` にし、腕は `return 段(…).await;` にした。段は `TurnOutcome` を返す (段の最後の値で、`return` は無い)。
- ループの後の結果の組み立て (`append_of`・`thinking` と `ctx` の取り出し・`drop(agent)`・ステップを使い切ったときの文・
  `final_answer`) は `finished_outcome` にし、関数の最後の式にした。
- `break` はどれも呼ぶ側のループの中のまま。

`agent` の持ち方: `failed_outcome`・`waiting_outcome`・`finished_outcome` は `AgentLoop` を値で受け取る。元も 3 か所とも
`agent.thinking`・`agent.ctx` を外へ動かして終わっていた (`AgentLoop` に `Drop` は無い)。`Failed`・`Pending` の腕は値を
動かした直後に `return` するので、ループの次の周回は無い。`finished_outcome` の中の `drop(agent)` は元の位置 (要約の文を送る前)
のまま。後片付けの順も変わらない: `agent` が先 (段の終わり)、`_closing` ほかの呼ぶ側の局所変数がその後。
`final_reply` も同じく値で渡す (`waiting_outcome` は `final_answer` の写しと答えに、`finished_outcome` は使い切ったときの文の
書き換えに使う)。

ほかの移動でない差 (ロジックの文の増減は無い):

- 段の関数の宣言・引数・戻りの型・`}`、呼ぶ行、段の最後の値 (`tools`・`normalized_history_count`)。
- `let ctx = ChatSessionState { … };` を `turn_session_state` の最後の式 `ChatSessionState { … }` に。
- 呼ぶ側の `let mut tools` を `let tools` に (書き換えは `turn_tools` の中)。
- `StepEnd::Pending { mut result, mut pending }` を `{ result, pending }` にし、`mut` は `waiting_outcome` の引数に。
- `followup` は `&Option<OperationFollowup>` で渡し、段の中の `followup.as_ref()` は元の字のまま。
- 受け取りを借用にしたための `&` の外し: `estimate_tokens(&user_message)` → `(user_message)`、
  `followup.splice_into(&mut messages)` → `(messages)`、`ToolSet::for_turn_with(…, &hosts)` → `(…, hosts)`、
  `append_of(…, &user_message, …)` 3 つ → `(…, user_message, …)`。`serde_json::to_string(&tool_schema)` は `&&[Value]` に
  なるが、同じ JSON の配列になる (clippy も通る) ので字を変えていない。

番人: `run_turn_over` を名指すのは呼び手 (`run_turn` と fs の `ai_chat/turns/run.rs`) だけで、中身を読む走査は無い。
`chat/harness/src/guards.rs` の番人 (環境変数・`static`・プログラムの起動・答えの読み・`println!`・アプリの名前・
AI-Router のクレート) は中身の字句を見るもので、足した段にそのどれも無い。段の関数は私的で、`lib.rs` の `pub use turn_loop::*;`
で外に出ない。段の関数の名前 7 個は、クレートのほかのどこにも無い。

確かめたこと:

- 名前: 元の名前は全部残り、増えたのは段の関数 7 個だけ。関数の外の行は元と同じ。
- clippy: 0 件。
- `cargo test -p ai-harness --lib`: 290 件が通る (分ける前と同じ数。`turn_loop::tests` のターンの答え・道具のターン・カード・
  ファイルの注記の試験を含む)。
- `cargo test -p fs --lib` (fs はハーネスを使う): 1,643 件が通り、落ちたものは無い (1 件は前からの ignore)。

## 最後の確かめ

6 つ目のコミット (`4f5efff7`) の上で `cargo test -p rag-core --lib` をもう一度流し、330 件が通った。rag-core の試験には fs の
ソースを道で読む番人 (`core/src/http.rs` の AI のクライアントの表、`core/src/logging.rs` の数の表ほか) があり、fs の試験では
走らないため (2 つ目のコミットの後の回は、3〜6 つ目の前だった)。`similarity.rs` の複数行の SQL の文字は、左の空白を除かずに
比べても元と同じ (ほかの 5 つの関数に複数行の文字列は無い)。
