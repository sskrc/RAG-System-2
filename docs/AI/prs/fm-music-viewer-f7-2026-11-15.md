# FM 音源ビューア F7: KSS ほか MSX のエンジン (`kss`・libkss) (2026-11-15)

方針: [fm-music-viewer-2026-11-14.md](../plan/open/fm-music-viewer-2026-11-14.md) の F7 (★: 信用しない曲を読むエンジン)。雛形: [F3](fm-music-viewer-f3-2026-11-15.md) (FMP)・[F3b](fm-music-viewer-f3b-2026-11-15.md)。
**実装・検証まで。耳での確認は F13。ドライバ (kss-drivers) の同梱は、ライセンスの判断が要るので親に返した (入れていない。下)。Release・タグは作っていない。**

## 決め

| 決め | 内容 |
| --- | --- |
| 別の WASM (`kss.wasm`・約 110 KB) | 98fmplayer と何も共有しない (`common/` を使わない)。バッファの管理は `wrapper.c` に持つ。上流は 7 つ: libkss (ISC)・emu2149 (PSG)・emu2212 (SCC)・emu2413 (OPLL)・emu8950 (OPL と ADPCM)・emu76489 (SN76489) が MIT・kmz80 (Z80。作者の言葉は「License: PDS」の 1 行) |
| API | PMD と同じ形の `fm98_kss_*`。ページの `PmdCore` が話す (`FmDriver` に `kss`・`kss-mbm` を足した。状態の並びだけがこのエンジンのもの) |
| `.mbm` は別の行・別の Worker | MoonBlaster の曲には中に印が無い (libkss:「undecidable」)。ページは `.mbm` に別の行 `kss-mbm` と、`fm98_kss_load_mbm` を呼ぶ別の Worker を持たせた (`FmEngineView`・プロトコルに「名前」の口を足さずに済む)。WASM は同じ |
| `.bgm` の `sniff` は**できる** | libkss の `KSS_isBGMdata` (Kaens の検出) を TS に同じ順・同じ数で移した (`kssSniff.ts`)。`kss-test/sniff-cross.mjs` が C と 15,000 件で答えを突き合わせて**差 0** (最初の版は 37/3000 の差: C の `sz` が `uint16_t` で 16 ビットに回り込むのを写していなかった) |
| 音色の再構成 | OPLL: 組み込み音色の番号とパッチ 8 バイト (カスタムは曲が書いたレジスタ 0〜7)。OPL: 2 つのオペレータと FB/CNT の 11 バイト。ページは `FmTwoOpTone` (`kind: 'op2'`) にして、音色パネルが表で出す。**曲の「聴いた順の音色の一覧」は作っていない** (`songTones` の型が 4 オペレータ用: 空) |
| チャンネルの表とメーター | PSG 3・SCC 5・OPLL の FM 9 と リズム 5・OPL の FM 9 と ADPCM・SN76489 の 3 音とノイズ (36)。メーターは `calc_with_per_ch` の生の出力のピーク。PSG・SCC 以外は使われたときに並ぶ (`optional`)。ミュートは `set_mask(a, b)` の 2 語 (SN76489 のノイズは止められない) |
| ループと長さ | libkss の見方: `.kss` は書き込みの列の繰り返し (過去 30 秒の書き込みが繰り返されたとき。最短 35 秒ほど)・ドライバの曲は I/O 0x42。止まるのは I/O 0x41 か 5 秒の無音 (後者は音を作らないと数えられないので、測りには出ず、鳴らしたときに出る: ループ回数が 255 になる)。`measure` は 2 つ目のプレイヤーを無音で回し (約 38 倍速)、上限は 90 秒分 (`FM98_MEASURE_TICKS_CAP`: 1 回の呼び出しをページの見張り 4 秒に収める)。`skip` は 1/60 秒ずつ回す (秒単位だと libkss のループ検出が書き込みの速さを取り違えて曲がループと見つからない) |

## ライセンスの判断が要った所 (止めて親に返す)

**kss-drivers (MGSDRV・KINROU5・MPK・OPX4KSS (OPLLDriver 内蔵)・MoonBlaster のドライバ)** は、`.mgs` `.mpk` `.mbm` `.opx` `.bgm` を鳴らすのに要る (libkss は曲の前にドライバの Z80 のコードを足して KSS の画像を作る)。libkss の LICENSE.md と README は「kss-drivers は libkss のライセンスに従わない」と述べ、kss-drivers の README は「これらのヘッダは著作権のある資料」と書き、**配布条件の記述は無い**。ヘッダ内の著作権表示: MGSDRV v3.18 (c) 1991-1994 Ain・1997-2001 GIGAMIX / KINROU5 (c) 1996,1997 Keiichi Kuroda・BTO / MPK (c) 1993 K-KAZ / OPX4KSS (c) 1989-1995 Ring (OPLLDriver)・Mikasen / MoonBlaster の `mbr143.001` (表示なし)。参考にした事実: GIGAMIX の MGSDRV のページは「MGSDRV の組み込みライセンス」(2020-12-06) に「1. プログラムは改変しないこと 2. ライセンスの表記をすること 3. ライセンスの料金はありません」と書く (ほかのドライバの条件は見つけていない)。**自分では許されると決めず、同梱しなかった**:

- `kss.wasm` は `-DEXCLUDE_DRIVER_ALL` でビルド。ドライバは `fm98_kss_set_driver(kind, bytes)` で外から与えられる (与えるまで、その形式の曲は `FM98_ERR_UNSUPPORTED`)。
- ページの行は、ドライバが束に入るまで `mgs` `mpk` `opx` `mbm` `bgm` を claim しない (`fmEngines.ts` の `KSS_DRIVERS_BUNDLED = false`。true にすると行が claim する)。`.kss` はドライバを要さず、claim している。
- 入れると決めたときの手順は `docs/fm-audio.md` の「ドライバを束に入れるとき」。
- kmz80 は作者の言葉が「License: PDS」の 1 行だけ (libkss の作者が NEZplug のソースから取り出して公開している)。`provenance` に事実だけを書き、ライセンス欄は `LicenseRef-PDS`。**これも親の目で見てほしい** (条件は見つかったが短い)。

`engines.json` の libkss・kmz80 の行の `provenance` (日本語と英語・3 文と 2 文) は事実だけで、許諾を主張しない (試験が許諾を表す言葉の無いことを見張る)。作者への連絡はしていない。

## 作ったもの

| 場所 | 中身 |
| --- | --- |
| `apps/fm-audio/kss/wrapper.c`・`build.sh` (**新規**) | ラッパー・ビルド (ネットワーク無し・固定の emsdk・`-DEXCLUDE_DRIVER_ALL -DNDEBUG`) |
| `apps/fm-audio/patches/libkss-safety.patch`・`kmz80-safety.patch`・`emu76489-safety.patch` (**新規**) | 下の「見つけた穴」 |
| `engines.json`・`notices.json`・`THIRD_PARTY_NOTICES.txt`・`licenses/` | 上流 7 行 (固定したコミットと tarball の sha256)・エンジン `kss`・出どころ |
| `scripts/fm-audio/kss-test/` (**新規**) | `kss-engine.test.mjs` (49 件)・`kss-client.mjs`・`song-builder.mjs` (Z80 の機械語で作る自作の曲)・ゴールデン `golden-kss.json` と `golden-from-reference.mjs`・`sniff-cross.mjs`・`native/` (`build.sh`・`harness.c`・`fuzz.inc`・`ref.c`) |
| `scripts/tests/test_fm_audio_kss.py` (**新規**) | 20 件 (エンジンの行・ドライバが入っていないこと・パッチ・出どころ・ラッパーの検め・状態の並びが C とページで同じこと・Node の試験) |
| ページ | `kssState.ts`・`kssView.ts`・`kssSniff.ts`・`kssRuntime.ts`・`kssEngineView.ts`・`engines/kss.worker.ts`・`engines/kssMbm.worker.ts`、`fmEngines.ts` (2 行・`KSS_DRIVERS_BUNDLED`)・`fmView.ts` (`FmTwoOpTone`・グループ `scc`)・`palette.ts`・`pmdCore.ts` (`kss`・`kss-mbm`)・`fmEnvironment.ts`・`FmTonePanel.tsx` (2 オペレータの表)・`fileExtensions.ts` (`bgm` を共有に)・ロケール 3 キー |
| 試験 (ページ) | `kssView.test.ts`・`kssSniff.test.ts` (+ `kssSniffCorpus.ts`)・`kssEngine.test.ts` (本物の WASM を `PmdCore`+`EngineSession` で)・`fmEngines`・`registry`・`fileExtensions`・`fmMusicLocales` の直し |
| `scripts/fm-audio/source-probe.mjs` | 節 `kss` (実ブラウザで `.kss` を開く) |
| `docs/fm-audio.md`・設計の F7 の行 | 「KSS エンジン」の節 |

## 見つけた穴 (fuzz・読み・UBSan)

Z80 は 1 標本あたり数百サイクルしか走れないので、**暴走は音の作業量を越えない** (`JR $`・割り込みを止めた `HALT`・メモリ全部が `DD` の列・I/O の書き込みを続けるループで確かめた: 鳴らす音の分の仕事しかしない)。そのため「作業量の許し」は WASM の側に置かず、libkss の中で曲が無制限にできる所だけを切った。

| 穴 | 直し | 試験 |
| --- | --- | --- |
| **OPX の `load_size` が 16 ビットで回り込み、大きな曲でバッファより多く書く** (ほかの 3 形式は直してあった。読み) | 0x8000 に切る・バッファを 0 で埋める | fuzz (ドライバを与えて ASan) |
| **`INFO` の場所が 32 ビットの足し算で回り込み 4 GB 先を読む** (読み) | 64 ビットで足す | `kss-engine.test.mjs` |
| **`INFO` の曲数 65535 で 17 MB を確保** (25 バイトのファイルから) | ファイルに入る数に切る | 変異 M3 で落ちる |
| `KSSPLAY_set_data` が毎回 `realloc` し、新しいメモリの中身 (前の曲) が曲に混ざる・測りのたびに再び | `KSS_fit` が 1 回・0 で埋める | 変異 M2 で落ちる (大きな曲の後に、バンクが 10 個足りない曲) |
| ファイルがヘッダより短いと `size - header_size` が回り込む・`msx_kanji_fix` が題の終わりを越える・MGS・MPK・BGM のヘッダの読みがファイルの終わりを越える | 検めを足す・0 の尾 (`KSS_DATA_TAIL` と `FM98_SONG_TAIL`) | 試験 + fuzz |
| MGS のドライバを 13 バイト先まで読む (ASan が fuzz で。ドライバを与えた時) | 0x2000 - 0x0D だけ | fuzz |
| MPK の `static extra[3][256]` が前の曲の文を残す・`KSS_set_*` が小さいドライバのあとに前の尾を残す | 0 で埋める | 読み |
| MBM の変換が 0x200 バイトに満たない曲の 0xCF 先を読む・`KSS_set_mbmdrv` が新しい大きさでなく古い大きさを検め、大きなドライバが `drv_code` を越えて書く | 検める | 読み |
| `VM_init_bank` が 255 を越えるバンク番号を置く・`MMAP_read_memory` が 16 ビットを越えるアドレスを読む (MGS の `@m` の文字列が 0xFFFF の先まで: UBSan の配列の範囲) | 255 で止める・アドレスを 16 ビットで切る | fuzz |
| **`decoded_length * 1000` が int で溢れ、約 45 秒 (48 kHz) で時刻が負になる** (符号なしで割るので 89 秒まで気づかれず、それを越えるとループの検出が数え直し) | 64 ビット | `kss-engine.test.mjs` の 100 秒の試験 (変異 M4) |
| **Z80 の核のフラグ表 (512) の添字が 9 ビットを越える** (プリフィクスの後の DAA の被演算子が前の命令の残りで、最大 64 KiB 先を読む。UBSan が fuzz で) | マスク | fuzz |
| **`apply_volume` の `data * volume` が int で溢れる** (曲が音量を +255 段にできる。UBSan が fuzz で) | 64 ビット | fuzz |
| **SN76489 の 2 バイト目が、ノイズの印 (adr 6・7) の後で `freq[3]` (次の配列) に書く** (UBSan が fuzz で) | adr が 3 音のときだけ | 変異 M5 で落ちる |
| ループ検出 `LPDETECT_update` の探索が最悪 `match_length × match_size` ≒ 10^9 回 (読み) | 比較の上限 (2^22) | **この穴を実際に遅くする曲は作れなかった**: 定数列・ある時刻で 1 度だけ変わる列を試したが、遅くならなかった。上限は読みだけで入れ、試験は無い (`WrapperGuards` が上限の文字を見るだけ) |

最初の版の fuzz (種 1101・1202・1303・1404 各 850 件・ASan+UBSan) は上の `apply_volume`・SN76489 の 2 つを UBSan が当てた (そのほかは最初の数百件で見つかって直した)。

## 検証

- **PCM は参照と同じバイト**: 7 つの曲 (3 チップ・マスク 2 通り・OPL・SN76489・バンク・KSSX の拡張ヘッダ) の WASM の PCM が、**パッチ無しのネイティブの libkss そのもの** (`ref`: 同梱の例 `kss2wav -n2 -r48000` と同じ設定) の PCM と 1 バイトも違わない (`golden-kss.json` は `ref` が作る)。
- Node `kss-engine.test.mjs` 49 件 (1 件は `FM_AUDIO_KSS_DRIVERS` が無いと skip)・Python `test_fm_audio_kss.py` 20 件・vitest (FmMusic・registry・fileExtensions) 通る・`tsc`・`eslint` は変えた所にエラーなし・`fm_audio.py check kss` OK。実ブラウザ `source-probe --only kss` は secure・plain とも 8/8。
- **fuzz (ネイティブ・ASan+UBSan・`shift-base` だけ外す・ドライバを与えて・直したパッチで)**: 構造を持つ生成 (KSSX のヘッダ・Z80 の機械語・バンク・INFO・MGS・MPK・OPX・BGM・MBM の構造) と壊したシード。**種 2101 2202 2303 2404 (`--structured 85`)・2505 (`--structured 95`)・3001 (最後のラッパーで)・各 850 件 (合計 5,100 件)。読めた曲は 742〜793 件・呼び出しは 1 種あたり約 12,000 回・サニタイザの報告 0・ハング 0**。ドライバは 6 つとも与えた。「0」は流した件数の下限で、穴が無い証明ではない (最初の 4 種 (1101〜1404) は直す前のパッチで UBSan の報告が出た: 上の表)。
- **変異 5 件** (パッチ・ラッパーを 1 行壊して WASM を作り直し、`kss-engine.test.mjs` を流す): M1 `render` の出力のポインタの検めを外す → 落ちる・M2 `KSS_fit` の 0 埋めを外す → 落ちる・M3 `INFO` の曲数の切り詰めを外す → 落ちる・M4 時刻の計算を 32 ビットに戻す → 落ちる・M5 SN76489 の添字の検めを外す → 落ちる。**最初は M2 と M4 が生き残った**: M2 は 0 の尾が 128 KiB あるので小さな不足は隠れる (バンク 10 個分足りない曲と、大きな曲で汚したメモリにした)・M4 は int の積が符号なしの割り算で 89 秒まで正しく戻る (100 秒の試験にした)。
- 同じバイト (2 回ビルド): 下の「束」。Python の `test_fm_audio*.py` 240 件のうち、**この写しの束が KSS だけ (+ PMD の WASM の写し) の部分的なもの**のため落ちる 2 件 (`test_fm_audio.RealEngines`・`test_fm_audio_rhythm.TheBuiltBundle`: 束に ymfm-probe・pmd・fmp・サンプルが無い) 以外は通る。`test_fm_audio_pmd.py`・`test_fm_audio_fmp.py` の「一時の木に写すディレクトリ」の一覧に `kss` を足した (エンジンの行が増えたので)。

## 見られなかったこと

- **聴き取り**: 耳の確認は F13。PCM は参照の実装との一致 (自作の曲) で固めた。実在の KSS の曲は、この機械に 1 つも無い (自作の Z80 の曲のみ): **OPLL のリズム・OPL の ADPCM・SCC の拡張・SN76489 の実在の曲の動きは未確認**。
- **ドライバを要する形式の実在の曲** (MGS・MPK・MBM・OPX・BGM): 実在のファイルは 1 つも無く、構造だけの生成 (ドライバを与えた fuzz) と、ドライバに乗せた構造だけの曲の決定性で確かめた。**MBK の読み込み (付属ファイル) は、ドライバを与えた試験 (`FM_AUDIO_KSS_DRIVERS`) だけが通る** (CI にはドライバが無いので skip)。
- **`.bgm` の誤判定の実測**: ゲームの `.bgm` の束が手元に無く、測っていない (`sniff-measure.mjs` と同じ測りは未実施)。
- カバレッジ (gcov) は測っていない。fuzz の道具が ADPCM・SCC の拡張・バンクの切り替えに届くことは、生成器が書く内容から言うだけで、数えていない。
- DAA の穴の試験は無い (参照も同じ読みをするので PCM で見分けられない。UBSan の fuzz だけ)。LPDETECT の上限の試験も無い (上)。
- SN76489 のノイズのミュート・曲の音色の一覧 (聴いた順)・曲の番号の選択 (KSS は複数の曲を持てる: 状態に範囲だけ出し、選ぶ口は `fm98_kss_*` に無い)・シークの後にループ回数が数え直されること (libkss の見方) は作っていない。
- 「聴き取り」の画面: 音色パネルの PSG の欄は PMD の SSG の表 (AR DR SR RR) を流用していて、PSG には意味が無い (0 が出る)。画面の細かい見た目は後から。
- `localStorage` の `failed` 文言は「55467 Hz」と書いたまま (エンジンごとの文言にしていない。KSS は 48000 Hz)。

## 束

`kss.wasm` (109,970 バイト) **`767f2a1e3ebf415e2f0ac9f5fa98076047eec01ac4ccfcce4598d63842a1f1cc`**・`kss.mjs` (11,736) `07e84815…`。`build.sh kss` を 2 回流して、2 つのファイルと `bundle.json` が 1 バイトも違わないことを確かめた。`fm_audio.py check kss`・`notices --check` OK・`assets-dist.py verify` は NG のまま (最初の Release の前で F0・F3 と同じ)。
