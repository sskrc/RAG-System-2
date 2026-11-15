# FM 音源ビューア F3b: PMD のドライバに FMP と同じ種類の穴が無いかを調べた (2026-11-15)

前: [F3](fm-music-viewer-f3-2026-11-15.md) (FMP の fuzz とレビューが 98fmplayer の FMP ドライバに 4 つの穴を見つけた)。方針: [fm-music-viewer-2026-11-14.md](../plan/done/fm-music-viewer-2026-11-14.md)。

FMP で見つかった 4 つの形は、(1) int の添字が負になる (2) 曲の値で引く配列の範囲 (3) `ch` が 0 の経路 (4) `% 値` の 0 割り。これと同じ形が、PMD のドライバ (`fmdriver_pmd.c`)・PMD が使う PPZ8 (`ppz8.c`) にあるかを、コードを読むことと、構造を持つ曲を作る fuzz で調べた。

## 結果: 穴が 1 つ (`ppz8.c` の 0 での余り)

**`ppz8_loop` の `offset %= (uint32_t)((loopendptr - loopstartptr) >> 16)`**。ループの長さは 2 つの 64 ビットの場所の差の下位 32 ビットで、0 のときの検めが無い (2 つの場所が同じときだけ先に返る)。PZI の声は開始と長さを 32 ビットで足す (`voice->start + voice->len` は uint32 の足し算) ので、**開始が 0x7ffffff0 (ファイルの値)・長さが 0x20 の声は終わりが 0x10 に回り込み**、ループの開始が「声の開始 + 0x80000020 ブロック」で、終わりが「声の終わり (-1)」だと、差が 2^32 ブロックになって下位 32 ビットが 0 になる。`% 0` は WASM の整数の割り算の trap (モジュールが終わる)。FMP の LFO の `% rate` と同じ形。PMD では曲が PPZ8 の声 (`0xff` n。声のループは PZI のファイルの値) を選び、PZI は付属のファイルなので、**曲と付属のファイルの組で届く**。FMP も同じ `ppz8.c` を使い、PDZF のモード 2 の 32 ビットのループの命令で同じ場所に届く (FMP 側では試験を足していない: 共有のコードで、下の PMD の試験が同じ関数を踏む)。

- **最小の再現**: PMD の曲 = ADPCM のパートが `b4` (PPZ8 の 8 チャンネルの場所) を置き、チャンネル 1 が `ff 00` (声 0) と 1 つの音符を鳴らす。PZI = 2336 + 64 バイトで、声 0 が (開始 0x7ffffff0・長さ 0x20・ループの開始 0x80000020・ループの終わり 0xffffffff・周波数 0x3e80)。スロット 1 に PZI を渡して描く。
- **直し**: `98fmplayer-safety.patch` に `ppz8.c` の 1 つの変更を足した (PMD の欄の 2 つを 3 つにした)。長さを `looplen` に取り、0 なら `(uint64_t)-1` を返す (声が終わる。2 つの場所が同じときと同じ)。0 でないときの結果は 1 ビットも変わらない。
- **試験**: `pmd-engine.test.mjs` の「a PPZ8 loop whose length is 0 in 32 bits …」(`hostile-worker.mjs` の `ppz8LoopOfNoLength`。Worker の中)。**直す前の WASM では `RuntimeError: remainder by zero` で落ちる** (確かめた)。`test_fm_audio_pmd.py` に、パッチの対象が 2 つのファイルで、`looplen` の検めを持つ試験を足した。
- **変異試験**: 直す前の WASM が落ちることと、直す前のネイティブの build (診断用に 0 を数える) で新しい fuzz がこの穴に 100 件前後で当たる (種 4002・4003 で数万回) ことで、試験と fuzz がこの穴に効くことを見た。ほかの変異はこの穴には要らないので作っていない (利用者の方針: 穴に効くものだけ)。

## 読んで調べて、無かったもの (コードの範囲)

`fmdriver_pmd.c` (6114 行) のうち、曲の値で添字・割り算・シフト・ポインタが決まる所を全部読んだ。FMP の 4 つの形に対して:

| FMP の形 | PMD |
| --- | --- |
| int の添字が負 (`current_ptr + ptr_diff - 4`) | **無い**: PMD のポインタ (`part->ptr`・`loop_ptr`・`r_ptr`・`r_offset`) は `uint16_t` で、足し算は `uint16_t` に収まる。`data[ptr]`・`data[ptr+1]` の読み (`0xf7` `0xf8` `0xf9` `r_ptr`) は `datalen < ptr+k` を int で比べてから読む。`data[toneptr-2]` は `toneptr < 4` を先に弾く。`pmd_get_toneptr` の `toneptr` は `uint16_t` で、`datalen < toneptr+0x1a` で先に返る (1 周しない) |
| 曲の値で引く配列の範囲 | **無い**: `adpcm_addr[tonenum]` (256 個・`uint8_t`)・`pantable[pan]` (`pan < 4` の検め)・`opnarhythm_ilpan[i]` (`i = (val>>5)-1` の `uint8_t` が `>= 6` で返る)・`ssgeff` (`>=` の検めは F2a のパッチ)・`pmd_cmd_table_*[cmd^0xff]` (`cmd < 0xb1` で返る)・`pmd_cmd_table_c0[data^0xff]` (`data < 0xf7` で返る)・`fm_slotkey` (`proc_ch` はドライバの値)。リズムの表 `pmd_ssgrhythm_opna_table[11]` の添字は `ssgrhythm` の 14 ビットのうち立っている最低ビットで、0 は検めてある |
| `ch` が 0 の経路 | **無い**: PPZ8 のパートは `proc_ch = 0..7` で、PPZ8 の関数は `ch >= 8` を弾く。FM/SSG の `proc_ch-1` を使う関数は、PPZ のテーブルから呼べない (null か専用の関数)。FM3 の拡張 3 つは `proc_ch` が 3 のまま。ADPCM・リズムのパートが古い `proc_ch` (3) のまま走るのは配列の範囲に収まる |
| `% 値` / `/ 値` の 0 | `pmd_calc_tempo` (`timerb` の 0 を検めてある)・`pmd_calc_tempo_rev` (`tempo` の 0 を検めてある)・ポルタメント (`clocks` の 0 を検めてある)・`pmd_rand` (定数 0x7fff)・LFO (`% 値` は無い)。**`ppz8.c` に 1 つ (上)**。`ppz8_channel_get_centered_samples` の `%= loopperiod` は直前に 0 を検めている。`ptrdiff / ppz8->srate` の `srate` はラッパーが 0 でない定数で初期化する |
| 符号つきシフト | `det <<= 2` (uint32)・`(note>>4)-4` の `<<`/`>>` (範囲は 0〜11)・`freq += portamento_diff << 4` と `u8s8(...) << 4` (負の値の左シフト。UBSan の `shift-base`: 98fmplayer の既知の未定義動作で、F2a から直さない扱い。clang はそのまま算術として出す)。変数のシフト量は `1<<(7-s)` などの 0〜7 だけ |
| ハング | `pmd_blkfnum_normalize` のループは `blk` が 8 段で尽きる。`pmd_lfo_tick` の `timera_cnt - timera_cnt_b` は `uint8_t` で最大 255 回。ほかは F2a の予算 (`PMD_CMDLOAD_BUDGET`) が掛かる |

リズムのパート (`pmd_part_proc_opnarhythm`) の `data[r_ptr++]` は検めの後に 2 回続けて読む (検めは 1 回目だけ): `r_ptr` が `uint16_t` なので 64 KiB の零の尾のバッファの中に収まる (ラッパーの設計)。`pmd_part_calc_gate` の `datalen < ptr+1` の向きは上流で逆 (範囲の外を読むのは `data[ptr]` が 64 KiB のバッファの中にあるので無害で、`0xc1` を見ない機能の欠けになる): 不具合の報告のみで、直していない。

## fuzz の道具 (`scripts/fm-audio/pmd-test/native/`)

- **`fuzz.inc` に構造を持つ曲の生成 `make_song2` を足した**: `--structured PERCENT`。11 パートのヘッダ・リズムのパターン表・メモの表 (PPZ8 の PCM の名前・点の入った名前・長い名前)・音色の表・5 種類のパート (FM・SSG・ADPCM・リズム・PPZ8) ごとのコマンド (オペランドの長さは `fmdriver_pmd.c` の表から数えた `cmd_len`)。値は 0・1・0x7f・0x80・0xff・6 (LFO の波形) などの効く値を多くした。LFO の 2 系統・包絡・ループ (`f6` `f8` `f9` `f7`・場所は同じ部分の前か不正)・テンポの 4 形・ポルタメント・PPZ8 の初期化 (`b4`・8 チャンネルの場所)・PPZ8 の声のループ (`ce`)・FM3 の拡張 (`c6` `c8` `c7`)・OPNA のリズム・SSG の効果の番号 (36〜43)。**付属のファイルも構造を持つ**: PPC (256 組の開始と終わり)・PVI (声が続く)・PZI (声が 32 ビットで回り込むもの・ループの開始が回り込んだ終わりと一致するもの)。`--structured` を付けないときは以前と同じ件 (種 41〜44・51〜54 の再現)。
- `harness.c` に `pcm` の `--ppz1` `--ppz2` (PVI/PZI をスロット 1・2 へ) を足した (再現用)。
- **道具の確かめ** (gcov のネイティブの build で 150〜200 件): ドライバの実行された行の割合は高く、`ppz8_loop` の 0 を取る分岐に 130 万回入った (PZI の声が鳴り、ループが回る)。最初の版は PZI の声が鳴る件が少なく、穴に当たらなかった (300 件で 0)。**第 1 スロットを PZI にする確率・回り込む声の割合・ループの開始が終わりと一致する割合を直して、直す前のパッチで 100 件前後で当たるようにした**。それでも実行されなかった行: `fadeout_*` (`d2` は何もしない命令で、ラッパーも `fadeout_speed` を立てない・到達できない)・`LFO_WF_ONESHOT` と鋸歯の折り返し (波形の値 6 を足した後は届く)・FM 効果音 (上流が未実装)。

## 流した fuzz (ネイティブ・ASan+UBSan・`shift-base` だけ外す・直したパッチで)

`--structured 80 --seeds LOFI3.M2,LOFI5.M2 --count 900`、`UBSAN halt_on_error` なし (報告は全部出る)。

| 種 | 件 | 読めた曲 | 拒否 | 呼び出し | 結果 |
| --- | --- | --- | --- | --- | --- |
| 9101 | 900 | 800 | 100 | 13,108 | エラー 0・ハング 0 |
| 9202 | 900 | 807 | 93 | 13,232 | エラー 0・ハング 0 |
| 9303 | 900 | 820 | 80 | 13,473 | エラー 0・ハング 0 |
| 9404 | 900 | 813 | 87 | 13,441 | エラー 0・ハング 0 |

合計 3,600 件。ほかに、道具の確かめの途中で流した種 2001 (1000 件・最初の版・直す前のパッチ)・3001〜3006・4001〜4003・5001 (各 60〜200 件) は、診断用の build (0 を数える) と直す前のパッチ。**「エラー 0」は流した件数の下限で、穴が無い証明ではない**。

## WASM と束

| | 前 | 後 |
| --- | --- | --- |
| `pmd.wasm` | `b4c353d9…` (170,496) | **`d9928358cc004b3bfbdfa7906ef6d53d34ac3a260b6b58a090871854aaf199fc`** (170,508) |
| `fmp.wasm` | `7e03341d…` (133,842) | **`28cc44dc1131935ac421a168107ab65a591efbba8203e92af7cd794c806f5cc9`** (133,892) |
| `pmd` の入力の digest | `77da6457…` | `55c930cc…` |
| `fmp` の入力の digest | `59b4ac2e…` | `5fe5606f…` |

`ppz8.c` は PMD と FMP の両方がビルドに入れるので、**2 つの WASM が両方変わる**。`pmd.mjs`・`fmp.mjs`・`ymfm-probe`・ほかの 17 ファイルは 1 バイトも変わらない。`engines.json` の `98fmplayer-safety.patch` の sha256 は `dacc63ac…` に替えた。`build.sh` を 2 回流して束 (`bundle.json` ほか)・ソースの束が同じバイトであることを確かめた。

## ゴールデン

**PMD のゴールデン (`golden.json`・`golden-ymfm.json`・`rhythm-golden.json`)・FMP のゴールデン (`golden-fmp.json`・`golden-fmp-ymfm.json`) は 1 バイトも変えていない**。Node の試験 163 件 (pmd-core・pmd-engine・rhythm-rom・fmp-engine) を核 3 つ (`libopna` `ymfm` `ymfm-ssg`) で流して全部通る (libopna の 1 件の skip は前から)。Python: `test_fm_audio*.py` 221 件 OK・`fm_audio.py check`・`notices --check`・`check-doc-links.py` OK。

## 見られなかったこと

- 実在の PMD の曲・PZI は参照の 2 つ (LOFI3・LOFI5) と自作のものだけで、PPZ8 の PZI を使う実在の曲では流していない。
- FMP 側に、この穴の試験は足していない (共有の `ppz8_loop`・PDZF のモード 2 の曲を作る道具が要る)。FMP の WASM でも直った版が入っていることは、`fmp.wasm` が変わったことと FMP の試験 40 件が通ることで見た。
- UBSan の `shift-base` (負の値の左シフト) は外した。MSan (未初期化の読み) は流していない (ASan は検出しない)。ドライバの構造体は静的な 0 で、ラッパーが作り直す。
- 実機 (耳・HTTPS) は F13。
