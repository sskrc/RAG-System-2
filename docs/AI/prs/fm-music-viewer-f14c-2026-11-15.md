# FM 音源ビューア F14c: `.muc` (MUCOM88 の MML) を自前の互換で鳴らす (2026-11-15)

方針: [fm-compat-preview-2026-11-15.md](../plan/done/fm-compat-preview-2026-11-15.md) の F14c (★・利用者の決め 3)。調査: [fm-compat-preview-2026-11-15.md](../research/done/fm-compat-preview-2026-11-15.md) の `.muc` の節。雛形: [F3](fm-music-viewer-f3-2026-11-15.md)・[F6](fm-music-viewer-f6-2026-11-15.md)・[F7](fm-music-viewer-f7-2026-11-15.md)。チップ: [F2e-3](fm-music-viewer-f2e3-2026-11-15.md) (ymfm のホスト)・リズム: [F4](fm-music-viewer-f4-2026-11-14.md)。サーバー側: [F12](fm-music-viewer-f12-2026-11-15.md)。
**実装・検証まで。コミットは写し (`~/fm-f14c`) でして、親が取り込む。push・タグ・Release はしていない。耳では聞いていない (F13)。**

## 利用者の決めと、権利の事実

- 利用者の決め: MML の文法は **Open MUCOM88 の wiki の MML リファレンスを読んで、構文を事実として取る**。**原本の実装 (Open MUCOM88・mucomDotNET・MucomWeb.Play・mml2vgm) は CC BY-NC-SA で、コードは見て写さない・使わない・ソースを開いて読まない**。音は原本と違う近似になる。`.mub` は対象外。
- **読んだもの**: wiki の `MMLReference` (命令の表・音色の定義 2 通り・SSG のプリセット 16 本・リズム・ADPCM・LFO・クロック・エコー・マクロの例。`raw.githubusercontent.com/wiki/onitama/mucom88/MMLReference.md`)・`About-MUCOM88-Windows` (タグの表・`#invert`・`#driver`・`.muc` の行の形)・`About-voice-data-files-and-voice-editor` (`@n:{ … }` の貼り付けの形)。**読まなかったもの**: リポジトリのソース・`pc8801src/`・パッケージの `readme.txt`・mucomDotNET の `MML.txt` ほか全部。リファレンスの文章はコードにも文書にも写していない。**表と式の数値は使った**: 命令の名前と構文・SSG のプリセット 16 本の値 (`SSG_PRESETS`)・リバーブの式・リズムの音の割り当てと範囲は、仕様の事実としてリファレンスの数値をそのまま使っている (文法と同じ扱い。コードは写していない・許諾は主張しない)。どの値がリファレンスのもので、どの値が自分で決めたものかは、下の「値の出どころ」の 2 つの表。
- **権利**: ページに権利の記述は無い (リポジトリ全体の README が CC BY-NC-SA 4.0 と述べる)。**リファレンスのページ自体の権利は確かめられていない**。**「明確に再利用を禁じている」場面には当たらなかった** (止めて親に返す条件には当たらない)。通知 (`notices.json`・`THIRD_PARTY_NOTICES.txt`・`engines.json` の `muc` の行の `provenance`) には、出どころの URL・「文法を事実として取った・SSG のプリセットとリバーブの式はリファレンスの数値をそのまま使った・コードは見ていない・写していない・リファレンスに数値の無い所だけを自分で決めた・許諾は主張しない・作者には連絡していない」・リポジトリの README が CC BY-NC-SA 4.0 と述べること・ページ自体の権利は確かめられていないことだけを書いた。許諾を示す語は入れていない (試験が見る)。

## 作ったもの

| 場所 | 中身 |
| --- | --- |
| `apps/fm-audio/muc/wrapper.cpp`・`build.sh` (**新規**) | チップだけの WASM (`muc.wasm` 37,101 バイト)。ymfm のホスト (`common/ymfm_host.cpp`・PMD/FMP と共有・**変えていない**) の C の API に `fm98_muc_*` の薄い口: `reset` `write` `render` `set_rom` `set_mask` `set_untimed` `level` `drums_playing` ほか。何も確保せず、ページに取らせるポインタも無い (ADPCM-B の RAM・ROM のイメージ・PCM のブロックは静的で、アドレスはモジュールが言う) |
| `apps/fm-audio/engines.json`・`notices.json`・`THIRD_PARTY_NOTICES.txt` | `muc` の行 (上流は ymfm だけ・BSD-3-Clause・`shared_dirs: ["common"]`・`provenance`)・`rhythm-rom` の `used_by` に `muc`。`fm_audio.py notices` で作り直した |
| ページ `mucText.ts` | 文字コード (UTF-8 → なければ Shift_JIS・BOM・末尾の 0x1a・CR LF/CR/LF・制御文字は空白)・行の切り方・`looksLikeMuc` (`sniff`) |
| ページ `mucCompile.ts` | コンパイラ: タグ・マクロの定義と展開・音色の定義 (Method 1・Method 2)・パートの命令列 (`OpBuf`) |
| ページ `mucPlayer.ts` | シーケンサ: 命令列 → YM2608 のレジスタ書き込み (tick ごと)・予算 |
| ページ `mucCore.ts` | `FmEngineCore` (WASM とシーケンサをつなぐ・状態の語・`measure`)。**状態は PMD の並び** なので画面は PMD のものをそのまま使う |
| ページ `mucView.ts`・`mucEngineView.ts`・`mucRuntime.ts`・`engines/muc.worker.ts`・`fmEngines.ts` (`muc` の行)・`fmEnvironment.ts` | 画面・環境・Worker・レジストリの行。`.muc` は共有の拡張子 (`fileExtensions.ts` の `fmMusicShared`)。画面 (F2c) のコードは**変えていない** |
| `locales/ja・en/translation.json` | `preview.fmMusic.muc.*` (「これは近似」の 1 文・種類・各コードの文) |
| サーバー `core/src/song_text.rs`・`media_types.rs`・`src/common/song_tags.rs` | `SHARED` に `muc` の行・`looks_like_muc` (viewer と同じ判定)・`muc_lines` (`#title` `#composer` `#author` を題・作曲者・編曲者に、`#comment` をメモに。UTF-8 か Shift_JIS)・`song_tags::read` が `format: "muc"` で返す |
| `scripts/fm-audio/muc-test/` | 曲 11 (`songs/`・自作・CC0・Shift_JIS と UTF-8 BOM を含む)・`golden-muc.json`・`sniff-corpus.tsv` |
| 試験 | `__tests__/mucCompile`・`mucPlayer`・`mucEngine`・`mucGolden`・`mucFuzz`・`mucView`・`mucSniffCorpus`・`mucTestSupport`・`scripts/tests/test_fm_audio_muc.py`・Rust の `song_text`・`media_types`・`song_tags` の試験・`fmEngines`・`registry`・`fileExtensions`・`fmSongRows` の期待の更新 |
| `scripts/fm-audio/source-probe.mjs` | 節 `muc` (実ブラウザ) |
| `docs/fm-audio.md` | 「MUCOM88 の MML (`muc`、F14c)」の節 |

## 設計: なぜ WASM はチップだけか

コンパイラとシーケンサを C で書いて WASM に入れる案もあった。**TypeScript にした** (Worker の中)。理由: (a) 他人の MML という信用しない入力の境界 (マクロ・ループ・予算) が、ネイティブの ASan を要さず、vitest だけで構造を意識した fuzz と変異試験に載る・(b) チップの側の WASM は PMD・FMP が使う ymfm のホストそのままで、新しいバイナリの穴が無い (`wrapper.cpp` は 100 行・確保しない)・(c) 書き込みの列が TS の値なので、ゴールデンを「コンパイラの出力」と「ymfm の PCM」に分けて固定できる。
ページの時計は**レンダーしたフレーム数**: tick k はフレーム `F_k` で、そのフレームまでレンダーしたとき書き込みをする。ホストの書き込み (busy の 24 単位) はその後ろに積まれるだけで、tick の位置を動かさない (書き込みが多くても曲が遅れない)。タイマー割り込みは使わない (WASM から JS を呼び返さない)。

## 文法の表 (リファレンスの範囲)

| 種類 | 対応 | 未対応 (画面に「このコマンドは未対応」) |
| --- | --- | --- |
| 行の形 | タグ `#名 値` (`#invert on` は効く)・マクロ定義 `# *n{…}` (複数行・入れ子)・音色の定義 `@n:{…}`/`@n`+38 個の数/`@%n`+25 バイト (`$` の 16 進)・パート行 `A`〜`K` を 1〜11 文字・`;` のコメント・`\|` は空白 | `#voice` `#pcm` のファイルは読まない (情報として言う)・`#driver mucomDotNET` と拡張タグ |
| 音符 | `c d e f g a b`・`+` `-`・長さ (分割・`%`クロック・`.`)・`r`・`^` (タイ)・`&` (スラー)・`{ }` (ポルタメント)・`l`・`C`・`o`・`<` `>`・`K` `k` (移調)・`D` (デチューン)・`q` (ゲート) | |
| 音量 | `v` (FM/SSG 0〜15)・`V`・`(` `)` (相対。`#invert` で逆)・`R` `RF` `Rm` (リバーブ)・`\=n1,n2` と `\` (エコー) | `s` (シャッフル・SSG の包絡の形)・`m` |
| テンポ | `t` (タイマー B)・`T` (四分音符/分) | |
| パン | `p` (FM/SSG は 0〜3・リズムは `p$12` の形) | |
| ループ | `[ ]n`・`/`・`L` | `J` |
| FM | `@n` (音色)・`H n1,n2,n3` (ハード LFO)・`M n1,n2,n3,n4` `MF` `MW` `MC` `ML` `MD` (ソフト LFO)・`y reg,data` | `S` (スロットのデチューン)・`yDM` `yTL` `yKA` `yDR` `ySR` `ySL` `ySE`・`MT`・`@"名前"` (voice.dat を読まない)・`@n=…` |
| SSG | `@0`〜`@15` (リファレンスの表の値)・`E AL,AR,DR,SL,SR,RR`・`P`・`w` | |
| リズム (G) | `@n` (6 ビットのマスク)・`v n1,…,n7`・`p` | |
| ADPCM (K) | 構文は読む・音は出さない | **K パートは未対応** (`#pcm` のファイルの形式がリファレンスに無い) |
| そのほか | `*n` (マクロ呼び出し)・`!` (パートの残りを無音)・`:` | |

(サーバーのタグの取り出しも `#title` `#composer` `#author` `#comment` だけ。`#memo` はリファレンスに無いので外した)

`:` は「そのパートの残りを読まない」、`D+n` は「相対」、`V` は「あとの `v` に足す量 (累積しない)」、`]` に数が無いときの回数は 2 という**自分の読み**を含む (リファレンスの書き方があいまいな所。試験が固定している)。

## 値の出どころ: リファレンスの数値と、自分で決めた値

**値ごとに 2 つに分ける。** 通知が「自前で決めた」と言ってよいのは、2 つ目の表だけ。

### リファレンスの表・式・範囲の数値 (そのまま使った)

| 何 | 値 | リファレンスのどこ |
| --- | --- | --- |
| SSG のプリセット `@0`〜`@15` | 各行の `E AL,AR,DR,SL,SR,RR`・ミキサー `P`・LFO `M n1,n2,n3,n4` (16 行) | 「SSG sound preset」の表 (`SSG_PRESETS`) |
| リバーブ `R` の式 | FM `int((v+R+4)/2)-4`・SSG `int((v+R)/2)` | 文法の表の注 |
| 既定のオクターブ・全音符のクロック数 | o6 (o1〜o8)・`C` 128 | 文法の表 |
| 音量・パン・ループ回数などの範囲 | `v` FM/SSG 0〜15・リズムの `v n1〜n7` (総合 0〜63・各音 0〜31)・`p` 0〜3・`H` の速さ 0〜7・PMS 0〜7・AMS 0〜3・`w` 0〜31・`P` 0〜3・`D` −32768〜32767・`K` −128〜128・エコー n1 0〜9 | 文法の表 |
| リズムの音の割り当て | `@` のビット (BD 1・SD 2・シンバル 4・HH 8・タム 16・リム 32)・`p` のタイプ 0〜5 とパンのビット (`p$12` はシンバルを右へ) | 「Rhythm track」・文法の表 |
| 音色の定義の並び | Method 1 (`FB,AL` と 4 行の `AR DR SR RR SL TL KS ML DT`)・Method 2 (25 バイトのレジスタの並び: OP1/OP3/OP2/OP4) | 「FM sound tone definition」 |
| タグの名前 | 17 個 (`mucom88` `title` `composer` `author` `voice` `pcm` `date` `time` `comment` `driver` `invert` `album` `copyright` `ver` `mucver` `mmlhash` `uuid`) | About-MUCOM88-Windows の表 |
| エコーの例の動き | `c\d\e\` が `c(4c)4d(4d)4e…` と同じ・n1=2 で前に 2 音が無ければ o1c | 「The idea of echo macro」 |
| `#invert`・`#driver` の値 | `on` で `<` `>` `(` `)` が逆・`mucom88` `mucom88E` `mucom88EM` `mucomDotNET` | About-MUCOM88-Windows |

### 自分で決めた値 (リファレンスに数値が無い所。原本の値ではない)

| 何 | 値 | 根拠 |
| --- | --- | --- |
| 1 tick | `16 * (256 - t)` フレーム (チップのフレーム = 55466.67 Hz)。1 tick = 1 クロック。全音符 = `C` クロック (既定 128) | OPNA のタイマー B の周期の式と、リファレンスの「`t` はタイマー B の値・`C` は全音符のクロック数」から |
| `T n` の換算 | `t = 256 - round(60 * 55466.67 / (n * C/4) / 16)` (T117, C128 → t200) | 四分音符が C/4 tick・1 分 = 60 秒から |
| 既定のテンポ・音量 | t200 (約 116 拍/分)・v12 | 既定がリファレンスに無い |
| 音高の基準 | **`o4a` = A4 = 440 Hz** (`o4c` = C4)・FM のブロック = オクターブ | リファレンスに基準が無い。FM の F-number は block 4 の C〜B = 618 655 694 735 779 825 874 926 981 1040 1102 1167 (`round(f * 2^21 / (55466.67 * 16))`)・SSG の周期は C0〜B0 = 7632 7204 6800 6418 6058 5718 5397 5094 4808 4538 4283 4043 (1996800 / (16 f)) をオクターブ数だけ右にシフト。**WASM で測った**: o4a は 440.1 Hz (FM)・SSG は 440 Hz の 1% 以内 |
| FM の音量 | 搬送波の TL に `(15 - v) * 4` (v0 は 127)。搬送波はアルゴリズムごと (0〜3 は OP4・4 は OP2 と OP4・5 と 6 は OP2〜4・7 は全部) | 1 段 3 dB (4 × 0.75 dB)・v1 で 42 dB。表がリファレンスに無い |
| SSG の音量 | `round(v * レベル / 255)` (レベルは包絡の 0〜255) | 線形。表が無い |
| SSG の包絡の刻み | レベルは 1/4 刻みで保ち、AR/DR/SR/RR を 1 tick に「その値だけの 1/4 レベル」(255 は一気)。AL から AR で 255 へ→DR で SL へ→SR で下がり続け→キーオフで RR で 0 へ | リファレンスのプリセットの値 (`E255,255,255,255,0,255` が平坦・`E255,255,255,1,255,255` が打楽器) がそう動く向きの最小の定義 |
| クォンタイズ `q` | キーオフは音の終わりの `q` クロック前 (1〜音長に収める) | リファレンスの文のとおり。丸めは自分の |
| ソフト LFO `M n1,n2,n3,n4` | 遅れ n1 tick・n2 tick ごとに更新・1 更新で n3・三角波 (n4 回上がり、2×n4 回下がり、…)・n4 が負なら折り返さない傾斜。単位は**FM が F-number の 1・SSG が周期の 1/8**。正で音が上がる | リファレンスは 4 つの名前しか言わない。プリセットの `M16,1,25,4` が弱いビブラートになる大きさに合わせた |
| ハード LFO | `0x22` = 8 \| 速さ・チャンネルの PMS/AMS・AMS が 0 でなければ全オペレータの AM を入れる | リファレンスの「速さ 0〜7・PMS・AMS」から。音色の AM の指定の持ち方が無い |
| ポルタメント | 半音の直線・最後の tick で相手の音に着く・オクターブ記号は終点を動かす | 刻みの記述が無い |
| リバーブの鳴らし方 | ゲートの終わりで音量を (リファレンスの) 式にし、`Rm0` は次の音まで・`Rm1` は音の終わりまで鳴らす | 式の使い方 (いつ・どこまで) はリファレンスに無い |
| エコー | 直前 n1 音のキーを、音量 n2 段下げ、既定の長さで。エコーは履歴に入らない・無ければ o1c | リファレンスの 2 つの例 (`c\d\e\` とその展開) と一致するように |
| リズム | `@` のマスクの音を、音符のたびに合計・各音のレベルとパンを書いて鳴らす。`r` は鳴らさない | リファレンスの表 |
| 定義の無い音色 | 4 つの正弦波の足し算 (アルゴリズム 7) で鳴らし、画面に言う | voice.dat を読まない |
| タグの読み方 | 行頭の `#名前` はファイルのどこにあっても (マクロの本体の中も) タグ・各名前の最初の 1 本が決まり (空でも)・コメントは最初の `#comment` だけ。値は空白とタブだけを落とす | リファレンスは書いていない。TS とサーバーを 1 つの規則にそろえた (レビューでの直し) |
| 曲の終わり・ループ数 | `L` を持つパートの周回の最小。全パートが終わったら鳴り終わりの 2 秒のあと 255 | 他のエンジンと同じ約束 |

## 信用しない入力 (★)

上限は定数 (`mucText.ts`・`mucCompile.ts`・`mucPlayer.ts`)。**どれも作業量か大きさで打ち切り、ハングしない**。

| 入力 | 上限 / 動き |
| --- | --- |
| ファイル | 256 KiB・20000 行・1 行 8192 (超えたら切って言う)・制御文字は空白にして言う (NUL・ESC)・文字コードは UTF-8 でなければ Shift_JIS・読めない形式は `format`・空と大きすぎは `size` |
| マクロ | 展開の深さ 16・1 パート 262144 文字・全体 1 MiB・**呼び出し 1 回も 1 文字の数**・番号 255 まで・定義 256 個・本体 64 KiB・開きっぱなしの `{` は「次の行から続ける」(ファイルの残りを呑まない)・開きっぱなしの `{` が読む量は全体で 1 MiB |
| 音色 | 256 個・1 つの定義は 64 個の数まで・値は範囲に収めて言う・閉じない `{` は言って次の行から |
| `[ ]` | 深さ 16・回数 1〜255 (数なしは 2)・**閉じない `[` は言って何もしない命令にする** (fuzz が見つけた穴。下) |
| 長さ・曲 | 1 音 65535 クロックまで・パートは 11・1 パートの命令 15 万・全体 60 万・診断は 200 件 (超えた数を言う)・`measure` は 50000 tick |
| シーケンサ | 1 tick に 1 パート 20000 命令・曲全体で `100000 + 256 × tick` 命令・1 tick に 512 回の書き込み。超えたパート (全体なら全部) は打ち切り、状態の旗 64 を立てる。`L` の後ろに音符も休符も無い周回は「することが無い」で終わる (打ち切りではない) |

## 試験・fuzz・変異

(下の「検証」に件数。)

- **ゴールデン** (`mucGolden.test.ts`・`golden-muc.json`): 曲 11 ごとに**書き込みの列** (フレーム・レジスタ・値の sha256) と**PCM** (最初の 5 秒か曲の終わり + 余韻・リズムは CC0 のイメージ) を固定。**参照の実装が無い** (原本のドライバは使わず、ソースも読まない) ので、PCM は「ページのコア (`MucCore`) が作るもの」と「ymfm の WASM に別のループが同じ書き込みを同じフレームで流したもの」が 1 バイトも違わないことで固める。コアが足すものが無いことを見るもので、**音が原本と同じことは固めていない**。
- **構造を意識した fuzz** (`mucFuzz.test.ts`): MML の語 (音符・長さ・ループ・マクロ・音色・タグ・パート) からファイルを作る (3 件に 1 件) か、曲をトークン単位で壊す (削る・倍にする・入れ替える・別の語にする・区間を繰り返す・数を巨大/負にする・括弧を開けたままにする・切る)。**6 つの種を各 840 件**、チップを通すのを 3 つの種で各 300 件、曲の切り詰め・1 バイトごとの変更。確かめること: コンパイラは `MucFormatError` 以外を投げない・シーケンサは投げず予算の内に収まる (1 tick の書き込み ≤ 512・レジスタは 0〜0x1ff・値は 1 バイト・tick は 16〜4096 フレーム)・1 件が 3 秒以内・画面に出すものが作れる・命令列のポインタが外へ出ない。
- **変異**: 下の「検証」。
- **TS と Rust の `sniff` は同じ答え** (`mucSniffCorpus.test.ts`・Rust の `the_muc_sniff_says_what_the_viewers_sniff_says_of_the_shared_corpus`): 702 件 (曲・曲を 1 バイトずつ壊したもの・MML でないテキスト) に同じ答え。

## 見つけた穴

- **閉じない `[` の命令** (fuzz が最初に見つけた): `LOOP_START` が回数 0・飛び先 0 のまま、`/` の飛び先は -1 のまま実行の列に残った。実行では飛ばない (回数 0 ・戻り先 -1 の分岐に入らない) が、命令列が自分の外を指す状態は不変条件の違反。**閉じなかった `[` とその `/` は、言った上で何もしない命令 (`NOP`) に変える**。
- **中身が空のマクロの木** (自分で考えた攻め): 展開した文字の数だけを予算にすると、何も出さないマクロが 8 つずつ別のマクロを呼ぶ 14 段 (8^14 回) がハングする。**呼び出し 1 回も 1 文字として数える**ようにし、試験を足した。
- **開いたままの `{` を 1 行ごとに置く**: 閉じない `{` の読みが毎回ファイルの残りを読むと、2 万行で 2.6 億文字。**全体で 1 MiB** の予算にした。
- **開いたままの `{` がファイルの残りを呑む**: 閉じない音色・マクロの 1 つで以降の全部が消え、「MML ではない」と言われた。**言った上で次の行から続ける**ようにした。
- **ホストの書き込みが tick の位置を動かす**心配 (PCM の遅れ): 書き込みの時刻は「レンダーしたフレーム数」で決め、ホストの busy を足さない設計にした (試験: 呼び出しの大きさ 1・777・4096 で同じバイト・skip と再生が同じ)。
- 試験が見つけた自分の不具合: SSG は 0 から上の矩形なので 0 交差の周波数測定が当たらなかった (測り方を直した)・曲の終わりの時刻が 1 tick 遅かった・SSG のリリースが最後の音符で切れていた (パートが終わっても包絡を最後まで走らせる)・ポルタメントが最後の音に着かなかった。

## レビューでの直し

読むだけのレビュー (ハング・メモリ・WASM の範囲に欠陥なし・中 2・低 5) の指摘を直した。

1. **[中・来歴] 通知と記録を事実に直した。** 最初の版は、SSG のプリセット 16 本とリバーブの式が「リファレンスの表・式の数値そのもの」であるのに、通知が「数値は自前で決めた」と言い、記録は「表・数値は写していない」と言っていた。**直し**: 通知 (`provenance`・`notices.json`・`THIRD_PARTY_NOTICES.txt`) は「SSG のプリセット 16 本の値とリバーブの式は、リファレンスの表・式の数値をそのまま使った (文法と同じく仕様の事実として取った)」と言い、**自分で決めたと言うのは、実際に自分で決めた値 (音高の基準・FM と SSG の音量表・包絡の刻み・ソフト LFO の単位・クォンタイズの丸め) だけ**にした。記録は上の「値の出どころ」の 2 つの表で、値ごとにどちらかを書いた。試験 (`test_fm_audio_muc.py`) が、新しい文があること・古い「数値は自分で決めたもの」の文が無いことを見る。コードは写していない・許諾は主張しない、は変えていない。
2. **[低・来歴] タグ名の出どころ。** `MUC_KNOWN_TAGS` の 17 個は、**読んだ 3 ページのうち About-MUCOM88-Windows の「MML tags」の表に全部ある**ことを、保存したページに `grep` して確かめた (レビューの「追えない」は当たらない。ページの名は `mucom88 title composer author voice pcm date time comment driver invert album copyright ver mucver mmlhash uuid`)。**追えなかったのは 2 種類だった**: (a) 拡張タグ 5 つ (`carriercorrection` `pcminvert` `opmclockmode` `opmpanreverse` `ssgextend`)・(b) `#memo`。**どちらも外した** (拡張タグの診断 `tag-extended` と翻訳も)。`#memo` は、この段の依頼文の「タグ (`#title` `#composer` `#memo`)」にあったが、リファレンスのタグの表に無い (表は `#comment`)。外したので、サーバーのメモも最初の `#comment` だけ。**正直に書く**: 5 つの拡張タグの名前は、**調査の段階 (`fm-compat-preview-2026-11-15.md` の調査) が mucomDotNET の文書 `MML.txt` から取った名前**で、この段の最初の実装はそれを調査の文書から写して使っていた。コードではなく文書の中の名前だが、「3 ページで確かめられる」ものではなかった。今回の実装は**その名前を使わない**。通知の「原本のコードは見ていない」は正しい (この段で mucomDotNET の文書もコードも開いていない)。
3. **[中・sniff] TS と Rust の答えをそろえた。** (a) 先頭が UTF-8 BOM のとき、TS は外してから読み Rust は生のバイトで読んでいた → Rust の `looks_like_muc` も、TS と同じ順 (長い頭は最後の改行で切る→BOM を外す→末尾の 0x1a を外す) で読む (`muc_judged`)。**同じ型の違いがもう 1 つあった**: 末尾の 0x1a (改行なしで終わるファイル) を TS は外し Rust は読んでいた。 (b) 行に U+2028・U+2029 があると、TS の `PART_LINE` の `.` が合わず no、Rust は yes → 正規表現を `[^]*` にした (`PART_LINE`・タグの値)。**コーパス** (`sniff-corpus.tsv`): 702 → 727 件。BOM + `#title` 始まり・BOM + パート行 3 本だけ・BOM + コメント始まり・改行なしの 0x1a・U+2028/2029 (コメント・タグ・MML の中)・64 KiB を超える UTF-8 の日本語を足した。TS と Rust の試験が同じ 727 件で同じ答え。
4. **[低〜中] Registry とソースの判定の頭をそろえた。** `Registry.tsx` は先頭 64 KiB (`PREVIEW_SNIFF_BYTES`) で `.muc` をこのビューアに割り当て、`FmMusicSource.tsx` は同じ `chooseFmEngine` をファイル全体で呼び直していたので、64 KiB より後ろの制御文字で no になり、テキストに戻らず `format` の誤りの画面になった。→ ソースも**先頭 64 KiB で判定する**。256 KiB を超える `.muc` は、**サイズ超過の画面** (`size`・ファイルを読む前に断る) のままにした: 他のエンジンも同じ扱い (MDX は 1 MiB・PMD は 64 KiB を超えたら `size`) で、割り当ては先頭 64 KiB しか見ないので、割り当てる前には断れない。試験 (`FmMusicSource.test.tsx`): 64 KiB の後ろに NUL のある `.muc` が開く・全体で判定すると断られる・256 KiB 超は読まずに `size`。
5. **[低] 切れ目が UTF-8 の文字の途中。** サーバーの `muc_lines` は 64 KiB で切った先頭に `from_utf8` をかけ、切れ目が多バイト文字の途中だと UTF-8 でも false になってタグが文字化けした。→ 判定する頭を TS と同じに (最後の改行で切る) し、さらに**末尾の不完全な 1 文字は UTF-8 のまま**扱う (`is_utf8_or_cut`)。試験: 64 KiB を超える UTF-8 の日本語で、切れ目を 6 通りずらしても題が日本語のまま (`song_tags.rs`)・不完全な末尾の関数の試験 (`song_text.rs`)。
6. **[低] タグの取り出しの規則を 1 つにした。** 違いは 3 つあった (空の最初の `#title`・`#comment`/`#memo` の本数・マクロの本体の中の `#title`)。**規則**: 行頭の `#名前` は**ファイルのどこにあっても**タグ (マクロの本体・音色の `{}` の中でも)・**各名前の最初の 1 本が決まり、空でも空のまま** (あとの `#title` は空を埋めない)・コメントは**最初の `#comment` だけ**・値は空白とタブだけを落とす。TS は `readTags` (コンパイルの前に全部の行を読む)、サーバーは `muc_lines`。**同じコーパスで一致を試験**: `tags-corpus.tsv` (727 件: バイト列と、画面が見せる題・作曲者・作者・コメント) を TS が書き、Rust の `song_tags.rs` の試験が同じ言葉を読む。
7. **[低] 「近似」と「未対応」を再生の前に気づける形にした。** 閉じた `<details>` の「メモ」の中にしか無く、バーの名前は英語の直書きだった。→ 曲のヘッダ (題の下) に**常時 1 行**の `role="note"`: 「近似のプレイヤーです。音は原本と違います。」+ 未対応のコマンドの件数 + エラーの件数 (ja/en。メモを開くと各行と桁)。`FmSongText` に任意の `caveat` を足し (`FmSongHeader.tsx` が出す。ほかのエンジンは何も言わない)、**名前**も翻訳 (`view.name` は描くときに読む: ja「MUCOM88 MML (互換・近似)」・en「MUCOM88 MML (compatible, approximate)」)。見た目は最小 (`.caveat` の 1 つの class)。

**変異** (3 と 5 だけ追加。別の写しで流した。**3 つとも落ちた**): 変異 N1 = Rust の `muc_judged` から BOM を外す所を消す → コーパスの試験 (`the_muc_sniff_says_what_the_viewers_sniff_says_of_the_shared_corpus` と BOM の試験) が落ちる / 変異 N2 = TS の `PART_LINE` を `(.*)` に戻す → `mucSniffCorpus.test.ts` と `mucCompile.test.ts` が落ちる / 変異 N3 = `is_utf8_or_cut` の「不完全な末尾は UTF-8」を消す → `a_cut_utf8_head_is_utf8_and_a_shift_jis_one_is_not` が落ちる。N2 は `mucSniffCorpus.test.ts` の 2 件と `mucCompile.test.ts` の 1 件、N1 は Rust の 2 件 (BOM の試験とコーパス)、N3 は Rust の 1 件が落ちた。

## 見られなかったこと

- **聴き取り** (F13)。音が MUCOM88 の原本とどれほど違うか (クォンタイズ・LFO の深さと速さ・SSG の包絡・音量・音高の基準 o4a = A4 は決めただけ) は測っていない・測れない (原本のドライバを使わない)。
- **実在の `.muc`**: この機械にあるのは自作の曲だけ。Koshiro 氏のサンプル (sampl1〜3) はリポジトリのパッケージにあるが読まなかった (取りに行く先がソースの木の中・方針に触れる)。**実在の曲の書き方 (`voice.dat` を前提にした音色番号・`#pcm` の ADPCM・拡張命令) は未確認**。音色が `voice.dat` にある曲は、定義の無い音色の代わりの音で鳴る。
- **リファレンスに無い部分**: 完全な構文 (ページ自身が「ソースを見よ」と書く)。`J`・`s`・`S`・`y` のスロット形・`m` は未対応にして言った。実在の曲がこれらを多く使えば音が大きく違う。
- ADPCM (K パート)・`#pcm`・`.mub`。
- 携帯・遅い機械での再生の余裕 (測っていない。WASM の ymfm は PMD と同じで、シーケンサは 1 tick に数十命令)。

## 検証

- **変異 7 件** (この表の穴に効く 1 か所ずつを外し、その穴の試験を流した。別の写しで流した): (M1) マクロの呼び出し 1 回も予算に数える → 外すと**ハング** (試験が殺される。最初の版は本体に空白があって文字の予算が先に効き、**生き残った**ので、本体を空にして直した) / (M2) 1 tick に 1 パートが走れる命令の上限 → 外すと**ハング**で殺される / (M3) 長さ 0 の周回で終わる → 落ちる / (M4) 1 tick の書き込みの上限 → 落ちる / (M5) 閉じない `[` を何もしない命令にする → 外すと**最初は生き残った** (不変条件の検査が `LOOP_START` の `0` を許していた) ので、検査を締め (飛び先が終わりの命令・回数 1〜255) 決め打ちの試験を足して、落ちる / (M6) 判定が制御文字と NUL を断る → 落ちる / (M7) `{` の読む量の全体の上限 → 落ちる。
- **Python** `scripts/tests/test_fm_audio_muc.py` 13 件・`fm_audio.py check muc`・`notices --check` OK。
- **Rust** (`cargo test --offline`・`CARGO_TARGET_DIR` は写しの外): rag-core の `song_text`・`media_types` 25 件 + muc の試験 4 件 (sniff・コーパス 702 件との一致・タグ・乱す)・fs の `song_tags`・`metadata_extractor` 18 件。**`Cargo.lock` は `--offline` の解決で書き換わったので戻した** (写しの `vendor/` が HEAD の取り込みの版と合わず `--locked` が通らない: 環境の話)。
- **ページ**: `vitest run` の全体 306 ファイル・2,774 件 (skip 43 は前から)。最初の全体で 4 件落ちた: 3 件は自分の変更の追随 (`unusedExports` が使われない `export` 18 個・`fmMusicLocales` のキーの数・`serverThumbnailExtensions` の共有の行) で直した。**残りの `chatMount` (5 秒の時間切れ) と 2 回目の全体の `kicadPcbLayers` の「線形時間」は負荷による時間の試験で、単独では通る** (どちらも自分の変更に関係しない)。最後の全体は 300 ファイルが通り、上の 1 件だけが時間で落ちた (単独では通る)。`tsc -p tsconfig.app.json` はエラー 0。`eslint` は自分のファイルでエラー 0。
- **実ブラウザ** (`source-probe.mjs --only muc`・secure と plain): 8 項目ずつ — SINGLE.MUC がビューアで開く・メモの先頭が「近似」の 1 文・付属ファイルは頼まない (リズムのイメージだけ)・チャンネルは FM1〜6・SSG1〜3・RHY・PCM・行と桁つきのエラーと「このコマンドは未対応」・Shift_JIS の題・散文の `.muc` はテキスト・コンソールにエラー無し。画面の鍵盤の表示は canvas なので、鍵の表示は DOM では見ていない。
- **`check-doc-links.py`**: 1 件 (`docs/native-stack-distribution.md`) は元の作業ツリーでステージされた削除の写りで、自分の変更に関係しない。`check-code-doc-refs.py` OK。
- 作業物 (`~/fm-f14c-target`・変異の写し・ログ・docker の一時) は最後に消した。

### レビューの後の検証

- **全体 vitest** (最後の 1 回): 306 ファイル・2,780 件。**4 件が 5 秒前後の時間切れ** (`chatMount`・`controlNames`・`breakpoints`・`voxParser`: ほかの作業が機械を使っている間の全体の流しで)。**その 4 つを `unusedExports`・`translationKeys` と一緒に単独で流すと 6 ファイル 34 件が通る**。この前の全体の流しでは `unusedExports` (使われない `export` が 2 つ: `MUC_KNOWN_TAGS`・`mucCaveat`)・`translationKeys` (**`noSpectrum` を消してしまっていた**: 翻訳の `muc` のブロックを書き直したとき、同じ位置にあった別のキーを巻き込んだ)・`mucFuzz` の 1 件 (5 秒の既定の時間切れ。件数が多いので 180 秒に) が落ちて、直した。`fmMusicLocales` のキー数は 137。
- **Rust**: rag-core の `song_text`・`media_types` 28 件 (muc の BOM・0x1a・U+2028・不完全な末尾・727 件のコーパスの試験を含む)・fs の `song_tags`・`metadata_extractor` 20 件 (タグのコーパス 727 件・64 KiB を超える日本語の試験を含む)。`Cargo.lock` は戻した。
- **Python** `test_fm_audio_muc.py` 14 件 (通知の新しい文を見る 1 件を足した)・`fm_audio.py check muc`・`notices --check` OK (**通知を直したので束とソースの束を作り直した**: `scripts/fm-audio/build.sh muc`・WASM のバイトは変わらない)。
- **`tsc -p tsconfig.app.json`** エラー 0・`eslint` エラー 0。
- **実ブラウザ** (`source-probe --only muc`): secure と plain で 10 項目ずつ (ヘッダの「近似」の 1 行が閉じたメモの外にあること・件数が出ることを足した)。
- **F14a・F14b が入った `origin/main` (`26fa7d79`) の上へ rebase した** (2 つの段を 1 つのコミットにして衝突を 1 回で解いた)。衝突は両方の意図を残して解いた: `engines.json`・`notices.json` (`fm_audio.py notices` で作り直し)・`fmEngines.ts` (syx の 2 行 + muc)・`fmEnvironment.ts` (`'syx' | 'muc'`)・`media_types.rs` の `SHARED` (行の順は `syx` のあとに `muc`。**順に依存する試験は、拡張子の順に並べて比べる形にした**: `fmSongRows`・`serverThumbnailExtensions`・`fmEngines`・`registry`)・`song_text.rs` (`reads_text` は `PMD || MGS || SYX_EXTENSION || MUC_EXTENSION`・mgs と muc の試験は別々に残した)・`song_tags.rs` (`read` は syx → 先頭の切り詰め → mgs → muc → PMD の順)・`docs/fm-audio.md`・`source-probe.mjs`・方針の表。rebase 後の全体 vitest は 312 ファイル・2,845 件で、落ちたのは `kicadPcbLayers` の線形時間の試験 1 件だけ (時間の試験・単独では通る)。tsc エラー 0・Rust 34 + 23 件・Python 14 件・`source-probe --only muc` 20 項目。

