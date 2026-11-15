# FM 音源ビューア F2a: 98fmplayer の PMD のコアのラッパー (2026-11-14)

方針: [fm-music-viewer-2026-11-14.md](../plan/done/fm-music-viewer-2026-11-14.md) の F2a (★)。調査: [fm-music-viewer-2026-11-14.md](../research/open/fm-music-viewer-2026-11-14.md)。前の段: [fm-music-viewer-f0-2026-11-14.md](fm-music-viewer-f0-2026-11-14.md)。
手順の本体は利用者向けの `docs/fm-audio.md` の「PMD エンジン」の節。この文書は「何をしたか・何が決まったか・何が残ったか」の記録です。
**Release は切っていません。** ★の段なので、実装のあとレビュー役が読み、その指摘 4 点 (「レビュー後の直し」) を直してからコミットした。方針の進捗表の F2a の ✅ は付けていません (親が付ける)。

## 設計の要約

- **エンジン `pmd`**: 98fmplayer の PMD のドライバ (`fmdriver/`)・YM2608 のエミュレータ (`libopna/`)・音色の表 (`tonedata/`) を、自前のラッパー `apps/fm-audio/pmd/wrapper.c` (C、約 800 行) で WebAssembly の C API (`fm98_*`、24 関数) にまとめた。画面 (`fmdsp/`)・FMP・各機種の入出力・ドラム ROM を読むファイルは**ビルドに入れない** (`apps/fm-audio/pmd/build.sh` の一覧が正本。試験が「入れていないもの」の名前を見張る)。
- **出力は 55467 Hz・ステレオ・16 ビット** (98fmplayer の既定)。AudioContext の周波数への変換は F2b (Worker)。再サンプルのライブラリは入れていない (調査・方針が挙げた libsamplerate は、この段では要らない)。
- **曲は 1 つずつ** (状態は static)。JS が `fm98_alloc` で取ったバッファに曲を入れて `fm98_pmd_load` に渡す。ラッパーは曲を**自分の 64 KiB + 零の尾のバッファに写す** (ドライバの 16 ビットのオフセットはどこを指しても曲の中)。付属ファイル (PPC・PVI・PZI) は曲のあと・PCM を作る前に渡す。
- **WASM は 132,850 バイト** (gzip で約 49 KB。調査の 98fmplayer-webasm は 553,923 バイト: あちらは画面・FMP・libsamplerate を含む)。`pmd.mjs` が 9,787 バイト。
- **ビルド**: `scripts/fm-audio/build.sh` の足場のまま。`engines.json` に上流 `98fmplayer` とエンジン `pmd` を足し、`pmd/build.sh` を書いた。**同じ入力で同じバイト** (WASM・`pmd.mjs`・`bundle.json` の sha256 が 2 回で一致)・**ソースの束を展開した木で `build.sh` を流しても同じバイト**。部分ビルド (`build.sh pmd`) と全体の `check` が両方通る (F0 の A2)。

方針からの違い:

- **パッチの置き場は `apps/fm-audio/patches/`** (依頼の文は `apps/fm-audio/pmd/patches/`)。F0 の `check_engines` が「`patches/` で始まる」を求め、方針 §3.4 もそう書いているので、足場を変えなかった。
- **`98fmplayer-webasm` の `fm_voldown` の既定 16 を取った** (下の「音の既定」)。98fmplayer 自身の既定は 0。

## 固定した上流

| 上流 | コミット | tarball の sha256 | ライセンス |
| --- | --- | --- | --- |
| [98fmplayer](https://github.com/myon98/98fmplayer) (myon98 = Takamichi Horikawa) | `4fa914e4b2b994cb3ccf92d571a20a7cdf1fe36a` (2024-07-23 の master の先頭) | `50dc3b2ef1ac339d5d54a499cbc28baadc1068852d6a16fb16d58dca4d0add48` (555,062 バイト。`pin` と別の `curl` で同じ) | BSD-2-Clause。`LICENSE` の sha256 `278922d33c609ef5f4becab4d5f8e7c2dd35d9958d501a0e165b96ec61e26b2c`、「Copyright (c) 2016, Takamichi Horikawa」 |

**サブディレクトリごとのライセンス (原文で確かめた)**: tarball に `LICENSE` は**ルートの 1 つだけ** (`find . -iname 'LICEN*' -o -iname 'COPYING*' -o -iname 'NOTICE*'`)。`fmdriver/`・`libopna/`・`tonedata/`・`common/` のファイルの冒頭に著作権やライセンスの表示は無い (`grep -rIi 'copyright|licen[sc]e|public domain|gpl|BSD|MIT|permission'` が拾ったのは `limit` などの語・`gtk/`・`curses/m4/` (autoconf の m4)・`win32/`・`sdl/` のプラットフォーム側の README だけ)。**上流の行は分けなかった** (BSD-2-Clause の 1 行)。複数のライセンスは無い。
念のため、**取り込んだファイルの中で出どころが気になる 2 つ**を記録する。どちらも上流の README が BSD-2-Clause の下に置いている:
- `fmdriver/ppz8-sinctable.inc` — 冒頭のコメントが fluidsynth (LGPL-2.1) の式を「reference」に挙げる。中身は窓付き sinc の係数の数表 (式がコメントにある)。コードを写したものではなく、式から計算した数。
- `fmdriver/pmd_ssgeff.h` — PMD の SSG 効果音の表 (波形の係数)。PMD (KAJA) の内蔵データを写したものと思われるが、**一次の根拠は確かめられなかった**。上流が BSD-2-Clause として配っている以上の確認は取れていない (下の「親に聞きたいこと」)。

**出どころの表示を足した** (2026-11-14、コミット `00852162`)。利用者が「KAJA 氏には連絡しない・PMD の出どころは表示に書く」と決めたので、`THIRD_PARTY_NOTICES.txt` と `notices.json` の 98fmplayer の項 (`engines.json` の上流の行の `provenance`。日本語と英語) に、次の**事実**を載せた (許諾の主張ではない): (1) `fmdriver/pmd_*` は M. Kajihara (KAJA) 氏の PMD の再実装で、PMD の著作権は KAJA 氏にある。(2) KAJA 氏は 2019-12-25 に PMD のドライバ・コンパイラ・プレイヤーの全ソースを公開し、「ソースについての著作権は放棄しませんが、ご自由に使って頂いて構いません」と述べた (出典 `http://www5.airnet.ne.jp/kajapon/tool.html`、同じ文が `dat/PMD_MC_PMP_source.zip` の `readme.txt` にある)。正式なライセンス文ではなく、再配布・派生物・商用の条件は書かれていない。(3) 98fmplayer の BSD-2-Clause は KAJA 氏の権利を変えない。(4) `pmd_ssgeff.h` の表は、KAJA 氏が公開した PMD 4.8s のソースの `EFFECT.INC` の表と数値が一致する (40 件)。

**取り込んだ部分**: `fmdriver/{fmdriver_common.c, fmdriver_pmd.c, ppz8.c}`・`libopna/{opna.c, opnafm.c, opnaadpcm.c, opnadrum.c, opnassg.c, opnassg-sinc-c.c, opnatimer.c}`・`tonedata/tonedata.c`・`common/fmplayer_work_opna.c` と、それらが include するヘッダ (`leveldata/leveldata.h`・`oscillo/oscillo.h` はヘッダだけ)。`fmplayer_drum_rom_load` は上流の `fmplayer_drumrom_{unix,win}.c` の代わりにラッパーが定義する (ROM を外から渡す口)。
**取り込まなかった部分**: `fmdsp/` (画面・フォントの表)・`common/{winfont.c, fmplayer_fontrom_*, fmplayer_file*, fmplayer_drumrom_*}`・`fmdriver/fmdriver_fmp.c` (FMP: F3)・`libopna/{s98gen.c, opnassg-sinc-sse2.c, opnassg-sinc-neon.s}`・`fft/`・`oscillo/` (波形の描画用のコードは無く、ヘッダだけ)・`gtk/` `win32/` `sdl/` `curses/` `pacc/` `soundout/` `img/`。

### パッチ (1 つ)

`apps/fm-audio/patches/98fmplayer-safety.patch` (sha256 `6bdb09c7404df5757e852fd68b7858ffc009609a4086a30cf835a16d29946dec`。`engines.json` が持ち、ビルドのたびにコンテナの中で検めてから当てる)。**悪意のある曲が起こせる 2 つの欠陥**を直す。ほかは何も変えない (予算の内の曲では出力は上流と同じバイト):

1. **曲が戻る跳び先のループで tick が返らなくなる**。ドライバは音符に着くまでコマンドを読み続け (`0xf8` `0xf9` `0xdf`…)、パートは終わりに着くとループ点に戻る。`f8 00 00 <自分>` のように音符の無い輪や、**ループ点がファイルの終わりそのもの** (曲を `0xf6` の直後で切ったもの) だと、ページが固まる。`pmd_part_cmdload` に、**1 tick が読めるコマンドバイトの数の予算 (1024。最初は 16384 だった。下の「レビュー後の直し」)** を付け、**読んだ数の総計 `pmd_cmdload_total` を数える**ようにした (ラッパーが作業量を見る)。終わりを読もうとした問い合わせも 1 回に数える (最初の版は読んだバイトだけ数えて、「ループ点がデータの終わり」の 35 バイトの曲で止まらなかった。6000 件の損傷した曲の試験が見つけた)。使い切ったら、問い合わせたパートを**ループ無しで**終わらせる。曲が普通のものなら 1 tick に数百も読まない。
2. **SSG 効果音の番号の境界** (`pmd_ssg_effect`): `if (effnum > PMD_SSGEFF_CNT) return;` は `>=` が要る。番号 40 が表の 1 つ先を読み、ドライバがそこで見つけたポインタを使った (ASan が見つけた)。

## ラッパーの C API

**契約**: 負の数は拒否 (`FM98_ERR_*`)。拒否したとき状態は変わらない。ただし `fm98_pmd_load` は、サイズ・形式の拒否では**曲を落とす** (失敗した読み込みのあとに前の曲は残らない)。ポインタが自分のバッファの外のときだけ (呼び手の誤り) 前の曲を残す。
エラー: `0` OK・`-1` STATE (曲が無い・遅すぎる)・`-2` SIZE・`-3` FORMAT・`-4` NOMEM・`-5` ARG (バッファの外のポインタ・範囲外の数)・`-6` UNSUPPORTED (X68000 の OPM の曲・PPS)・**`-7` STALLED (曲が、作った音に見合う以上の作業をした: 打ち切られ、以後 `render`・`skip` は同じ答え。読み直せば戻る)**。

| 関数 | 中身 |
| --- | --- |
| `fm98_version()` `fm98_sample_rate()` `fm98_layout(i)` | API の版 (1)・55467・状態の配置と上限の数 (`i` は 0〜19。下の「状態」と、`pmd-client.mjs` の `layout`) |
| `fm98_alloc(len)` `fm98_free(ptr)` | JS が曲や出力を置くバッファ。1 つ 4 MiB・同時に 8 個・合計 12 MiB まで。`fm98_free` は自分が渡したポインタだけ受ける (二重 free・途中のポインタは ARG)。`_malloc`/`_free` は輸出しない (試験が見張る) |
| `fm98_pmd_load(ptr, len)` | PMD の曲を読む。1〜65535 バイト。先頭の 1 バイトが 0 (OPNA) で、ドライバの検め (`pmd_load`) を通るもの。1 (X68000 の OPM) は UNSUPPORTED、それ以外は FORMAT。曲は写されるので JS は渡したバッファを捨ててよい。**読み直せば、チップ・ドライバ・付属ファイルは全部作り直し** (巻き戻しはこれ。ドライバは曲のメモリに書くので、曲の続きから戻せない) |
| `fm98_pmd_unload()` | 曲を落とす (「停止」)。以後の曲についての呼び出しは STATE |
| `fm98_pmd_pcm_name(slot, out, cap)` `fm98_pmd_pcm_status(slot)` | 曲が名前で指す付属ファイル (slot 0 PPC・1 PPZ1・2 PPZ2・3 PPS)。名前は Shift_JIS のまま・空白を取り・拡張子なし・8 バイトまで。状態は 0 無し・1 要る・2 読んだ・3 壊れていた・4 未対応 (PPS) |
| `fm98_pmd_load_pcm(slot, ptr, len)` | 付属ファイルを渡す。slot 0 は PPC (256 KiB + ヘッダまで)、slot 1・2 は PVI か PZI (ヘッダ `PZI0/1` で見分ける。4 MiB まで)。**PCM を作り始めたあとは STATE** (チップのメモリに書き込むため) |
| `fm98_pmd_render(out, frames)` | PCM を作る。**1 回 16384 フレームまで (4096〜8192 で使う)**。`out` はステレオ交互の int16 (`frames*4` バイト・4 バイト境界) |
| `fm98_pmd_skip(frames)` | 音を捨てて進める (シーク)。**1 回 5 秒まで** |
| `fm98_pmd_ppz_digest(bank)` | PPZ のバンク (0・1) が持つ声の表と長さの FNV-1a。失敗した読み込みが何も変えないことの試験に使う (曲が無い・バンクが無ければ 0) |
| `fm98_pmd_measure(loops, max_ticks, out4)` | **音を出さずに**曲の長さを測る (コピーしたドライバとダミーのチップ)。`out`: [0] 結果 (0 ループに達した・1 曲が終わった・2 予算切れ)・[1] tick・[2] 終わりまでのフレーム・[3] 初めてループ点に戻ったフレーム (戻らなければ 0xffffffff)。再生中の曲には触れない。測りの時間: LOFI3 で 1.5〜14 ms |
| `fm98_pmd_text(line, out, cap)` | 曲のテキスト (0 曲名・1 作曲者・2 編曲者・3〜 メモ)。**Shift_JIS のまま** (デコードは F2c)。長さを返す (cap より長ければ切る)・無ければ -1 |
| `fm98_pmd_tone_count()` `fm98_pmd_tone(i, out44)` | 曲の音色表 (26 バイトずつ) の数と、音色 1 つ (音色の記録: 下)。表に長さは無い: 表は曲のテキストの始まり (コンパイラが 2 バイトの `00 ff` を置く) の手前で終わる、と見て数える (pmdc の出力 2 曲で確かめた。ほかのコンパイラは未確認) |
| `fm98_tone_string(format, tone44, buf, cap)` | 音色を MML の 1 行 (0 PMD・1 FMP・2 VOPM) にする (`tonedata_ch_string`)。**オペレータは 1 2 3 4 の順で出す** (上流は 1 3 2 4 の順で出し、貼り戻すと 2 と 3 が入れ替わる。LOFI3.MML と pmdc の出力で確かめた) |
| `fm98_pmd_set_mask(opna_mask, ppz8_mask)` | ミュート (`LIBOPNA_CHAN_*` のビット: FM1〜6・SSG1〜3・ドラム 6・ADPCM / PPZ8 の 8ch) |
| `fm98_pmd_state(out, cap_words)` | 状態 (下) |
| `fm98_set_rhythm_rom(ptr, len)` `fm98_has_rhythm_rom()` | リズム ROM (ちょうど 8192 バイト・MAME の `ym2608_adpcm_rom.bin` の並び)。**渡さなければリズムは無音** (ドラムのデータが無い)。len 0 で外す。F4 の差し込み口 |
| `fm98_set_options(ssg_ymf288, ssg_mix_q16, fm_hires_sin, fm_hires_env, ppz8_interp)` | 音の設定。既定は 98fmplayer の GUI の既定 (SSG は YM2608 の作り方・0 dB・PPZ8 は sinc) |
| `fm98_set_default_voldown(fm, ssg, adpcm, rhythm, ppz8)` | 曲が言わないときの PMD の音量ダウン。**既定は FM 16・ほか 0** |

### 状態 (`fm98_pmd_state`)

`uint32` の語 704 個 (`fm98_layout(0)`)。JS は `Uint32Array` で読み、符号付きの欄 (detune) は `Int32Array`。**配置は `wrapper.c` の enum が正本**で、試験が (`pmd-client.mjs` の `state()` で) 全部の欄を読んでいる。

| 場所 | 中身 |
| --- | --- |
| ヘッダ 32 語 | 版・フラグ (bit0 読んだ・1 再生中・2 一時停止・3 OPM・4 音色を曲が持つ・5 PMD のメモ形式)・ループ回数・timer B・timer B の tick 数 (全体・ループ内)・ループの長さ (`measure` を呼んだあと)・作ったフレーム (64 ビット)・**テンポ**・SSG のノイズ・ミュート (opna・ppz8)・小節・拍・小節の長さ・音量ダウン 5 つ・付属ファイルの状態 4 つ・SSG のレジスタ (ノイズ・ミキサ・エンベロープの周期と形)・リズムの TL とリズムが鳴っているビット |
| トラック 21 × 16 語 (32〜) | FM1 FM2 FM3 FM3 拡張 3 つ FM4〜6 SSG1〜3 ADPCM PPZ8 ×8 の順 (98fmplayer の `fmdriver_track`)。`playing`・`info`・`ticks`・`ticks_left`・**`key`** (上位 4 ビット = オクターブ・下位 = 音名。0xff は休符)・`actual_key` (ピッチベンド・LFO 後)・**`tonenum`**・**`volume`**・`gate`・`detune`・`fmslotmask`・`ssg_tone`・`ssg_noise`・`ppz8_ch`・**`level`** (チップが出したピーク。読むたびに「前に読んでから」の最大。単位は出力のもので満杯が 1<<15。FMDSP の目盛りは `(20·log10(level/32768)/48 + 1)·32`)・`pan` |
| ドラム 6 × 4 語 (368〜) | BD SD TOP HH TOM RIM のレベル・鳴っている・左・右 |
| SSG 3 × 16 語 (392〜) | **PMD のソフトのエンベロープ** (旧形式 = AL DR SR RR・新形式 = AR DR SR RR + SL。どちらかは `new_env`)・状態・エンベロープの音量・ミックス・音量・チップの音程の周期・チップの音量・ミキサ |
| FM 音色 6 × 44 語 (440〜) | **チップが今持っている FM の音色** (音色の記録) |

**音色の記録 44 語**: `[0]` 番号・`[1]` ALG・`[2]` FB・`[3 + 10·slot + k]` が AR DR SR RR SL TL KS ML DT AM (k = 0〜9)・`[43]` は 0。**slot の順は YM2608 のレジスタの順 = ファイルの順 (オペレータ 1・3・2・4)**。画面に出すときは `[0, 2, 1, 3]` で OP1〜4 に直す (LOFI3.MML とファイルで確かめた)。生きている音色 (チップ) の TL はボリュームで暗くなる (キャリアの TL = 曲の値 + 音量の効き)。`AM` は曲の音色表では AM ビット、**チップから読んだものは 0** (libopna はハードウェア LFO を持たない)。DT はチップの 3 ビットの値のまま (4〜7 は 0・-1・-2・-3)。

## メモリ上限の実測

| 場合 | 結果 |
| --- | --- |
| 初期 | 8 MiB (`-sINITIAL_MEMORY`)。曲と音を作るだけなら**増えない** (LOFI3 の 60 秒を作っても 8.0 MiB) |
| 最悪の保持 (最大の曲・最大の PPC・4 MiB の PVI と PZI の 2 つのバンク・ラッパーのバッファ) | **42.2 MiB** (試験 `memory`。初版は 40.4 MiB: 出力バッファを 256 KiB から 64 KiB にした代わりに、別の static が増えた) |
| 理論の最大 | ラッパーのバッファ 12 MiB + PPZ バンクの展開 2 つ (1 つ 16 MiB。展開のバッファは入力の 4 倍) + 本体 約 2 MiB = 約 46 MiB |
| 宣言 | **`-sMAXIMUM_MEMORY=134217728` (128 MiB)**。F0 の 256 MiB から半分にした。`pmd/build.sh` が共通のフラグのあとに足す (あとのフラグが勝つ)。試験が WASM の memory セクションの最大を読んで 128 MiB 以下を要求する (外すと落ちる) |
| `-sABORTING_MALLOC=0` | 確保に失敗すると `malloc` が null を返し、ラッパーは NOMEM を返す。モジュールは落ちない |

## 実測した曲と PCM

曲は**著作権の確かなものだけ**使った: Ian Johnson の `LOFI3` `LOFI5` (CC0。リポジトリの README が全体を CC0 と言う。pmdc でコンパイルした `.M2` は w-dee/98fmplayer-webasm の試験が持つもの。sha256 は出どころの README と一致) と、w-dee の生成器が作った CC0 の PPC・PVI・PZI・FMP・PLAY6 のファイル、自作の小さな曲 (`song-builder.mjs`。数音)。出どころは `scripts/fm-audio/pmd-test/fixtures/PROVENANCE.txt`。商用ゲームの曲は使っていない。

| 曲 | 結果 |
| --- | --- |
| LOFI3 (1,165 バイト) 10 秒 | **PCM の sha256 `df9b33c2…` が、参照の実装 (w-dee/98fmplayer-webasm の `tests/golden/LOFI3-55467-s16-10s.wav`) の PCM と 1 バイトも違わず一致**。ピーク 4424。ただし FM の音量ダウンを 16 にしたとき: 0 のままだとピークが 8849 で、1,075,286 / 1,109,340 サンプルが違う |
| LOFI3 30 秒 | ピーク 4913。固定 (golden) |
| LOFI5 (1,988 バイト。FM3 拡張・SSG・リズム) 20 秒 | ピーク 2249。固定。リズム ROM 無しではリズムは無音 (最初のドラムは 15.2 秒) |
| 長さ (`measure`、ループ 1 回) | LOFI3 102.66 秒 (3265 tick)・LOFI5 136.62 秒 (3457 tick)。実際に再生して `loop_cnt` が 1 になるフレームは測りの値と tick 1 つ (720 フレーム) の中で一致 |
| 状態 | LOFI3: トラック 7 本が鳴る・テンポ 40・曲名 "A Day at the Beach"・作曲者と編曲者 "Ian Johnson"・音色表 3 つで、`@0` は ALG 0・FB 7・各オペレータの値が MML (`LOFI3.MML`) と一致 (OP1〜4 とファイルの slot の対応も) |
| 自作の曲 (FM1: C E G と休符・SSG1: C) | キー (0x40 0x44 0x47 0xff)・音色番号 1・音量 100・timer B 0xc0・音符の長さ 24・チップの FM 音色 (ALG 7・TL)・SSG の周期 (238.5 に 3 以内) が曲の内容と合う。ミュートで出力が 0 になる。ループ回数が進む |
| 付属ファイル | PPC を渡すと ADPCM のレベルが 137 → 1291 に上がる。壊れた PPC・短すぎる PVI・音の入っていない PVI は FORMAT で、状態が 3 になる。TESTPVI・TESTPZI は読める |
| 速さ | **PCM を作る速さは実時間の 17〜19 倍** (LOFI3・LOFI5。他のセッションが走っている負荷 12 のホストで)。`skip` は 29〜35 倍 (30 秒を 0.9〜1.0 秒)。60 秒を進めるのに 2.5〜3.5 秒。**3 分の曲の終わりへのシークは 6〜10 秒**。`measure` は 2 ms |

## 試験・変異

- **Node の試験 `scripts/fm-audio/pmd-test/pmd-engine.test.mjs` 50 件** (`node --test`。ビルドした WASM を Node で動かす。グルーが `ENVIRONMENT=web,worker` なので、Node を worker に見せかける): API の輸出・配置の数・`eval` が無い・メモリの宣言・参照の実装と一致する PCM・固定した PCM 4 つ・ブロックの大きさによらず同じバイト・`skip` と `render` の等価・テキスト・音色表・MML の 3 形式・長さの測り・状態の欄・ミュート・ループ・付属ファイル・リズム ROM・拒否する入力 (ポインタ・サイズ・範囲・二重 free・失敗した読み込み)・悪意のある曲 (自分への跳び・ループ点がデータの終わり・予算の境界・最大サイズの乱数・損傷した 300 件)・SSG 効果音の境界・メモリ。**悪意のある曲は worker のスレッドで走らせ、時間切れでスレッドを終わらせる** (固まったドライバがテストを固めない)。
- **Python の試験 `scripts/tests/test_fm_audio_pmd.py` 25 件**: `engines.json` (固定・ライセンス・パッチの sha256・ビルドする一覧)・実物の engines.json の変異 12 件・ラッパーの読み (ポインタを取る API はすべて `in_pool` で検める。外した変異で見つかる)・上の Node の試験を流す。全体の `python3 -I -m unittest discover -s scripts/tests` は **137 件** (F0 の 112 件から 25 件増) で全部通る。
- **変異 (WASM を作り直して試験にかけた。`mutate.sh` はスクラッチ。パッチを入れた最後の版に対して流し直した)**:
  1. 入力の検めを外す (`fm98_pmd_load` のポインタの検めとサイズの上限・`fm98_pmd_render` のポインタの検め) → Node の試験 2 件が落ちる。
  2. メモリの上限を外す (`pmd/build.sh` の `-sMAXIMUM_MEMORY`) → メモリの宣言の試験が落ちる。
  3. パッチを外す (`engines.json` の `patches` を空に) → 6 件が落ちる (ループ点がデータの終わりの曲・自分への跳び 2 件が 20 秒で時間切れ・損傷した曲の試験が 180 秒で時間切れ・予算の境界・SSG の境界)。
  4. パッチの 2 つ目の部分 (SSG の境界) だけを外す → SSG の境界の試験 1 件が落ちる。
  5. **予算が終わりの問い合わせを数えない最初の版のパッチ**に戻す (読んだバイトだけ数える) → 「ループ点がデータの終わり」の試験が 20 秒で時間切れになって落ちる (ほかは通る = この 1 件だけがその穴を見張る)。
  6. パッチの sha256 を外す (0 にする) → ビルドが `check_engines` で止まる (「パッチの sha256 が違います」)。
  7. ライセンス文を消す (サブディレクトリでなく上流のものだが、上流の行は 1 つなので同じ) → ビルドが止まる (「license_path のライセンス文がありません」)。束からライセンス文を落とす変異は Python の試験 (`check_bundle` が「束のライセンス文が違うかありません」)。
- **ネイティブの ASan + UBSan の fuzz** (スクラッチ。`apps/fm-audio/pmd/wrapper.c` を gcc で上流のコードと一緒にビルドし、LOFI3・LOFI5・自作から 11 通りの壊し方の曲を作って、読み込み・テキスト・音色・状態・測り・ランダムな付属ファイル・PCM・`skip` を呼ぶ): 最初の版で **hang 1 つ (パッチの 1 の前半)** と **OOB の読み 1 つ (パッチの 2)** と、**予算が終わりの問い合わせを数えない穴 1 つ** (Node の長い fuzz が見つけた 35 バイトの曲) を見つけて直した。最後の版は seed 41〜44 (各 3000 件、読み込めた 7,756 件) で**エラーなし**。Node の WASM でも、損傷した曲 6000 件 (試験の 300 件と同じ乱数の続き。件 723 が上の 35 バイトの曲) を 27 秒で流し、300 ms を超える件も例外も無かった。UBSan の `shift-base` (負の値の左シフト、`ppz8.c:310`・`opnafm.c:235`・`fmdriver_pmd.c:1712`) は上流の未定義動作だが、実害の無い算術で、clang はそのまま算術として出すので**直していない** (報告のみ)。

## 上流の欠陥として見つけたこと (報告)

- 曲が戻る跳び先のループ・SSG 効果音の境界 (上のパッチ)。
- **`tonedata_ch_string` の PMD 形式はオペレータを 1 3 2 4 の順で出す** (PMD の MML は 1 2 3 4)。ラッパーの `fm98_tone_string` で直した (パッチではない)。
- **曲のループが無いとき**、98fmplayer は止めず、パートが終わったあと `loop_cnt` が毎 tick 増える (`work->playing` は偽にならない)。長さの測りは終わりの tick で `loops` に達したことになる。**ループの有無は `measure(1)` と `measure(2)` の `frames` の差が tick 1 つぶんほどしかないかで見分ける** (試験が固定)。
- 外部音色 (`data[0] == 0x18`) は上流が未対応のまま。F2e。

## レビュー後の直し (2026-11-14)

読むだけのレビュー役 (ASan+UBSan の fuzz 約 7 万件でエラー 0・LOFI3 の 10 秒が参照と 1 バイトも違わないことを確かめた) の指摘 4 点と、見張られていない変異を直した。

| 指摘 | 直したこと | 確かめ方 |
| --- | --- | --- |
| 1 予算 16384 は **1 tick の上限で、実時間の上限ではない** (音色セット 8000 回の曲で `render(65536)` が 1.3〜1.7 秒 = 音声 1.18 秒より遅い・最悪 2.86 秒・`measure(1, 0xfffff)` は 14〜16 分の見積り。実在の曲 LOFI3・LOFI5 の最大は 1 tick あたり 84〜116 で標本は 2 曲) | (a) **1 tick の予算を 1024 に**。(b) パッチが読んだ数の総計 `pmd_cmdload_total` を数え、ラッパーが **1024 フレームごとに「読み込んでから作った音の分」(基本 32768 + 1 フレームあたり 4) と比べて、超えた曲を打ち切る** (`FM98_ERR_STALLED` -7。呼び出しごとではなく**読み込みからの累計**で見るので、小さな呼び出しを重ねても逃げられない)。`measure` は総計 262144 まで。**呼び出しの大きさも絞った**: `render` 1 回 65536 → **16384 フレーム**・`skip` 1 回 60 秒 → **5 秒** | 実在の曲 (native): LOFI3 は 120 秒で読んだ数が総計 3,969・LOFI5 は 140 秒で 3,448 (許す量は 2,600 万以上)。**悪意のある曲** (`f6 fc fa` のあとに `ff 01` を 480 回・1 tick の音符・もう 1 つのパートは長い音符で曲が一周しない): `render(4096)` 7〜9 ms (音声 74 ms)・**1 ブロック目で打ち切り**・`skip(5 秒)` は 16 ms で STALLED・`measure(1, 0xfffff)` は 19 ms で結果 2。`ff ff` を 8000 回 (レビュー役の形) は、パートが 1 tick で予算を使い切って終わるので `render(4096)` 7 ms・`skip(5 秒)` 253 ms (これは普通の速さ)・`measure` 0.3 ms。**1 つの読みあたりの費用は 0.12 µs 前後** (最初に私が「3 µs」と見積もったのは誤り: 10.9M 読みで 1.3 秒から逆算)。1 tick 1024 の持続は 1.2 µs/フレームで実時間 (18 µs/フレーム) の 15 倍速。試験 (worker のスレッドで) と、変異 (チェックを外す・基本量を 4000 倍に緩める・`measure` の上限を外す) が落ちる |
| 2 `fm98_pmd_text` の cap の切り詰めを見張る試験が無い | cap より長い曲名 (100 バイト・cap 16) を渡し、**cap 以降が書き換わらず**、返る長さは 100 のことを確かめる試験。cap の方が長いときも | `memcpy(out, s, n)` に変える変異で落ちる (試験 1 件が先に落ち、あふれたヒープで他の試験も崩れる) |
| 3 失敗した PVI の読み込みで `voice[]` が書き換わったまま残る | `g.ppz8.buf[bank]` を**値で退避**し、失敗したら書き戻す。見張りに `fm98_pmd_ppz_digest(bank)` (声の表と長さの FNV-1a) を足した (**API は 24 関数**) | 2 つ目の声で失敗する PVI (声 0 は 64 サンプル、声 1 が足りないデータ) で、空のバンクも、読み込み済みのバンクも、失敗の前後で digest が同じ。もう 1 つのバンクは触れない。書き戻しを外す変異で落ちる |
| 4 `fm98_pmd_render` の `out` に 2 バイト境界の検めが無い | 他の関数と同じ `& 3` の検めを足した | `pcmPtr + 2` (バッファの中・境界の外) が ARG。検めを外す変異で落ちる |
| 変異で見張られていなかった `FM98_POOL_TOTAL_MAX` の検め (`FM98_BANK_MAX` は等価で不要) | 4 MiB を 2 つ取ったあと 3 つ目は 0 (スロットは空いている・1 つあたりの上限の内) で、1 MiB は取れる、という試験。前の試験の「総計」の検めは、スロット 8 個 × 1 MiB が総計に届かないので何も見ていなかった | 総計の検めを消す変異で落ちる |

この直しの変異 (WASM を作り直して試験にかけた): 上の「`memcpy` の cap」「書き戻し」「`render` の境界」「総計」「作業量の打ち切り」「作業量の許す量を緩める」「`measure` の作業量」の **7 件**がすべて Node の試験で落ちた。
ネイティブの ASan + UBSan の fuzz は、直した版で seed 51〜54 (各 3000 件、読み込めた 7,711 件) エラーなし。

**レビュー役が調べた事実 (`pmd_ssgeff.h` の権利。私は決めず、`THIRD_PARTY_NOTICES.txt` にも手を入れていない。親が確認する)**: 表の中身は PMDWin (C60) の `table.cpp` の SSG Effect Table と同一。上流の 98fmplayer は BSD-2-Clause。KAJA 氏の PMD の配布条件は、一次の文書では確かめられなかった。ドライバ全体が PMD の再実装である。

## F2b に送ること (Worker・Worklet・時計)

- **Worker の流れ**: モジュールを 1 回作り、`fm98_alloc` のバッファを曲・出力 (16384 フレーム = 64 KiB)・状態 (704 語)・音色の記録 (44 語) の分だけ持ち続ける。読み込み → 付属ファイル → (`measure`) → `render` を 4096〜16384 フレームずつ。ブロックごとに `state()` を読み、`epoch` を付ける。**状態の `level` は「前に読んでから」の最大**なので、読むのはブロックごとに 1 回。
- **再サンプル**: ラッパーは 55467 Hz で返す。AudioContext (44100/48000) への変換は Worker の中で (BSD の再サンプラを選ぶ。この段では入れていない)。
- **シーク**: 戻る = 曲と付属ファイルを読み直して `skip`。進む = `skip` (実時間の約 20〜30 倍。1 回 5 秒まで。5 秒ずつ呼ぶ)。**呼び出しは 1 回ごとに Worker の監視の時計の下に置く** (`render` は 4096〜8192 フレーム、`measure` は `max_ticks` を小さく (普通の曲は数千 tick)。長すぎたら Worker を捨てる)。3 分の曲の終わりへ 6〜10 秒かかるので、**節目ごとの保存 (チェックポイント) を検討する**: ただし `g` のコピーは内部のポインタ (チップ・タイマー・ドライバ・ADPCM の RAM・ドラムのデータ・PPZ のバッファ) の付け替えが要り、ラッパーに足す仕事になる。`measure` が 2 ms で済むことから、「ドライバだけを先に進めてレジスタの書き込みを記録し、チップにまとめて流す」道もあるが、チップの包絡はミキサの中で進むので試していない。
- **ループと終わり**: ループ回数の上限は `loop_cnt` を見て呼び手が決める (98fmplayer の `wavesave.c` は `loop_cnt >= n` からソフトでフェードアウトする)。ループの無い曲は上のとおり。`H_LOOP_TIMERB_CNT` は `measure` のあとに入る。
- **ミュート/ソロ**: `fm98_pmd_set_mask` はチップのミキサの段で効く (レベルは落ちない: FMDSP も同じ)。
- **dev (平文 HTTP)**: Worker と WASM は動く (F0 の実測)。`state()` を `PlaybackAnchor` の時刻で読む「無音で進める」は `fm98_pmd_skip` ではなく `render` を捨てる形でも作れる (skip の方が少し速い)。
- **FM3 拡張・PPZ8**: トラックの配列に入っている (FM3 拡張は `info` が FM3EX のときだけ意味がある)。PPZ8 のパートの曲は試験の曲が無い (PPZ のパートを持つ PMD の CC0 の曲は見つからなかった)。

## F4 に送ること (リズム)

- **口は `fm98_set_rhythm_rom(ptr, 8192)`**。libopna は `opna_drum_set_rom` でこの 8192 バイトを ADPCM-A の 4 ビットのサンプルとして**その場でデコード**する。区間 (`libopna/opnadrum.h` の `OPNA_ROM_*_START`): BD 0x0000〜0x01bf・SD 0x01c0〜0x043f・TOP 0x0440〜0x1b7f・HH 0x1b80〜0x1cff・TOM 0x1d00〜0x1f7f・RIM 0x1f80〜0x1fff (バイト。1 バイトに 2 サンプル、上位 4 ビットが先)。出力は 55467 Hz に、BD〜HH を 3 倍・TOM と RIM を 6 倍に伸ばして鳴らす (つまり ROM のサンプル周波数は BD〜HH が 18489 Hz・TOM と RIM が 9245 Hz)。
- **ROM を渡さないときの音は無音** (ドラムのデータの指す先が無い)。**`0` で埋めた ROM は無音にならない** (ADPCM の復号が増え続けて鋸波になる。実測: LOFI5 の 15 秒から、ドラムのレベルが 1788 に上がる)。`0x80` で埋めた ROM (4 ビットの値が +・- の交互) はほぼ無音 (レベル 2)。F4 の ROM を差す前の「リズム無し」は、**ROM を渡さない・外す** (`len` 0) のを使う。
- **ドラムの `playing` は ROM が無いと真のまま張り付く** (ドラムのデータの無い間は index が進まない。LOFI5 で実測: 15 秒すぎのあと最後まで真)。F2c の「リズムが鳴っている」表示は、`level` を使う。
- 試験は 8192 バイトの合成の ROM (`i & 16` の矩形) で「音が出る・外すと元の無音」を確かめている (固定した hash あり)。**F4 の ROM は別に固定する**。

## F2d・F2e・F3・F13 に送ること

- **F2d**: `companions(head)` はファイル名だけ (`fm98_pmd_pcm_name` が返す名前は `/` `\` `..` を含まない: 8 バイトの Shift_JIS のうち空白を除いたもの。ただし名前の中のバイトは曲のものなので、呼び手が検める)。PPC は `.PPC`、PPZ は `.PVI` か `.PZI` (`fm98_pmd_load_pcm` がヘッダで見分ける)。`.m` の `sniff` は「先頭の 1 バイトが 0 か 1・その後ろの 2 バイトずつのアドレスがファイルの中」(`pmd_data_init` と同じ検め)。**FMP・PLAY6・PPC・PVI・PZI のファイルは `fm98_pmd_load` が FORMAT で返す** (試験が固定)。`.m26` `.m86` は、w-dee の README が「PLAY6 = FMP の系」とし、CC0 の `CC0-PLAY6.M86` も FMP のドライバが読む形式なので、**F3 の FMP が受ける** (PMD のエンジンは受けない。曲の中身で PMD → FMP の順に試す)。**X68000 の PMD (`.m` の先頭が 1) は UNSUPPORTED** (98fmplayer はこれを OPNA で鳴らす = 間違った音。表示は「X68000 版 PMD は未対応」)。曲名・コメントの位置: `pmd_get_memo` のとおり (メモの表は音色表の 4 バイト前が表のアドレス・2 バイト前がフラグ `0x40` か `0xfe` つきの 0x41 以上・表は文字列へのアドレスの並び: PPC の名前・曲名・作曲者・編曲者・メモ…。フラグが 0x42 以上で 1 つ・0x48 以上でもう 1 つ前に PPZ・PPS の名前が足される)。
- **F2e**: `fm98_set_options` と `fm98_set_default_voldown` が、音の差の出る所 (SSG の作り方・FM の hires・既定の音量ダウン) の口。**既定の FM 音量ダウン 16 は、参照の実装 (w-dee) が「PC-98 の PMD の常駐ドライバの既定」とするもの**で、一次の根拠を確かめていない (確かめられた事実は、これで参照の実装の WAV と 1 バイトも違わないこと)。F2e の聞き比べで決めるときに、PMD の文書 (`/DF`) か実機で確かめる。**ドライバとチップの結び目**: 98fmplayer のドライバは `work->opna_writereg` で書く (チップは libopna 固定ではなく、`opna_writereg_libopna` を別の関数に差し替えれば別のコアに流せる: 方針 §8 の「結び目」は**ドライバの側は差し替えやすい**)。
- **F3**: `fmdriver_fmp.c` を `pmd/build.sh` の一覧に足し、`fm98_fmp_load` を足せば、同じ WASM に FMP が載る (チップ・状態・測りは `struct fmdriver_work` の共通の部分)。FMP の曲を PMD と別の WASM にするなら、`libopna` が重複する。
- **F13**: 長い fuzz は `scripts/fm-audio/pmd-test/hostile-worker.mjs` の `damaged` (`count` を増やす) が使える。**6000 件のうち 1 件 (件番号 723) が、予算の穴で固まった**。数万件の fuzz で出る穴がまだ残る可能性がある。

## 確かめられなかったこと

- 実機 (HTTPS) の聴き取り。この段では音をスピーカーで聴いていない。PCM は参照の実装の WAV との一致と、自作の曲の内容との一致で固めた。
- **FM の音量ダウンの既定 16 の根拠** (上)。
- `pmd_ssgeff.h` の表の出どころ (上)。
- **PMD 以外のコンパイラが作った曲の音色表の終わり** (`fm98_pmd_tone_count` の見方)。pmdc の出力 2 曲だけで確かめた。
- **PPZ8 のパートを持つ曲と PPS・P86**: PPZ のパートの曲は試験に無い (バンクを読めることだけ)。PPS・P86 は上流が未対応。
- **実物の PMD (商用・配布物) の曲**: 使っていない (権利が確かでない)。`.m` の `sniff` の誤判定と取りこぼしの実測は F2d で、実ファイルの束を見つけてから。
- Firefox・Safari・ブラウザの中での動作 (この段は Node)。ブラウザ (headless Chrome) の Worker での動作は F2b。WASM は F0 で Chrome の module Worker で動くことを実測したのと同じビルド設定。
- ソースの束・Release の実際 (Release は切っていない)。

## 親に聞きたいこと

1. **FM の音量ダウンの既定を 16 にしたこと** (参照の実装に合わせた。98fmplayer の既定は 0)。F2e で決めるまでこれでよいか。0 にすると、LOFI3 は参照の実装より 2 倍の大きさ (ピーク 8849) になる。
2. **`pmd_ssgeff.h` (PMD の SSG 効果音の表) の出どころ**。上流が BSD-2-Clause として配っているが、PMD (KAJA) の内蔵データを写したものなら、権利の筋が上流の宣言より細いかもしれない。利用者の確認が要るか。要らなければ、ビルドからこの表を外す (SSG 効果音 `0xd4` が鳴らなくなる) 選択もある。
3. **X68000 の OPM の PMD を UNSUPPORTED にしたこと** (方針 §3.7 の「OPN/OPM」の OPM の音色表示は、チップが違うので PMD のエンジンの外)。
4. **パッチの置き場を `apps/fm-audio/patches/` にしたこと** (依頼は `pmd/patches/`)。

## レビュー役に特に見てほしい点

- **`pmd_part_cmdload` の予算** (`apps/fm-audio/patches/98fmplayer-safety.patch`): 終わりの問い合わせ・使い切ったあとの「ループ無しで終わる」が、すべての固まり方を塞いでいるか。ほかに `cmdload` を通らない無限ループが無いか (`for (;;)` を全部読んだ: ほとんどが `cmdload` を通る。リズムの `r_ptr` のループはデータの終わりか `0xff` で終わる)。
- **`wrapper.c` のポインタの検め** (`in_pool`): 範囲・境界・整数のあふれ (`len` が 64 ビット・`a - base` の比較の順)。**`fm98_pmd_load_pcm` の PPC** は `pmd_ppc_load` に非 const のポインタを渡す (ドライバは書かない)。**`fm98_pmd_measure` が `g` と別の static (`m`) を使い**、`measure_status` が `w->timerb_cnt` の差から時間を数える作りが、実際の再生の長さと合うか (LOFI3 では tick 1 つ以内で一致)。
- **失敗した PPZ バンクの読み込み**: 2 回目の `fm98_pmd_load_pcm` が途中で失敗すると、そのバンクの音声表 (`voice[]`) が書き換わったまま、`data`・`buflen` は前のままになる。ミキサは `buflen` を検めて読むのでメモリは安全だが、音は壊れうる。直すか。
- **ライセンスの表示**: BSD-2 の「バイナリの再配布では表示を載せる」を `THIRD_PARTY_NOTICES.txt` が満たしているか (全文・著作権の行・RAG-System の変更 (パッチ) の記載)。サブディレクトリのライセンスは存在しない、という確認 (上の grep) が妥当か。
- **`fm98_tone_string` のオペレータの順の直し**が、PMD の MML として正しいか (LOFI3.MML で確かめた)。VOPM・FMP の形式は類推で、確かめていない。
- **音色の表の数え方** (`tone_table_count`) の仮定 (`00 ff` の 2 バイト手前で終わる)。

## 検証 (コミット前)

`python3 -I -m unittest discover -s scripts/tests` (137 件)・`node --test scripts/fm-audio/pmd-test/pmd-engine.test.mjs` (50 件)・`scripts/fm-audio/fm_audio.py check` と `notices --check`・`scripts/check-shell.sh` (shellcheck)・`scripts/check-doc-links.py`・`scripts/check-code-doc-refs.py`・`scripts/assets-dist.py verify` (4 つの manifest)・ビルドを 2 回流して同じバイト・ソースの束を展開した木での再ビルドが同じバイト・WASM を作り直した変異 7 件 (上の 1〜7)。
