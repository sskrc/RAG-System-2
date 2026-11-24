# FM 音源ビューア F8: GME のエンジン (`gme`・`.nsf` `.nsfe` `.hes` `.spc` `.gbs` `.ay` `.sap`) (2026-11-15)

方針: [fm-music-viewer-2026-11-14.md](../plan/done/fm-music-viewer-2026-11-14.md) の F8。雛形: [F3](fm-music-viewer-f3-2026-11-15.md)・[F3b](fm-music-viewer-f3b-2026-11-15.md) (信用しない曲を読むエンジンを足す手順)。**実装・検証まで。耳での確認は F13。写し (`~/fm-f8/`) でコミットし、push・Release・タグは作っていない。**

## 決め

| 決め | 内容 |
| --- | --- |
| 上流 | **Game_Music_Emu (libgme)**・`libgme/game-music-emu` のコミット `9e23d10f9fd2a6a2f33b10912dd8dc7153258995` (タグ 0.6.5)。LGPL-2.1-or-later (各ソースの冒頭が「版 2.1 かそれ以降」)。拡張音源 VRC7 の `ext/emu2413` は MIT。ライセンス文は `license.txt` (LGPL の原文) を `licenses/LGPL-2.1-gme.txt` に取り込んだ。MIT の許諾文は上流の `provenance` に事実として載せた (原文の 3 文。`THIRD_PARTY_NOTICES.txt` と画面に出る) |
| WASM | **別の WASM (`gme.wasm`)**。7 つの形式だけ (VGM・GYM・KSS・YM2612・YM2413 は入れない: 別の段のエンジンが持つ)。`GME_TYPE_LIST` で形式の表を絞る (上流のチェックイン済みの `gme_types.h` は全部を挙げる) |
| 音色 | **音色の表は出さない**。これらのチップに FM の音色は無く、曲のファイルにも表が無い。画面はチャンネルの表・メーター・鍵盤を出し、音色のパネルは「音色の表がありません」と言う |
| 長さ | 曲に長さ (NSFE の time・SPC の秒・AY のフレーム数) があればそれ。無ければ**ループ 1 回につき 75 秒** (libgme の既定 150 秒 = 2 ループ)・**30 分を超えない**・終わりの 3 秒を `set_fade` で小さくする。7 つの形式のどれも**ループの長さを持たない** (libgme が持つのは `.m3u` から読んだものだけで、ビューアは `.m3u` を読まない) |
| 曲番号 | NSF・NSFE・HES・AY・SAP・GBS は 1 ファイルに複数の曲。**画面の殻に曲の切り替えは無かった**ので、最小のものを足した (下) |
| 拡張子 | 7 つとも専有・`sniff` なし。**`.gbs` は `.gb` と衝突しない**: ROM_SYSTEMS (エミュレータの表) は `gb` `gbc` だけで、拡張子の判定は末尾の拡張子ぜんぶの一致。`fmEngines.test.ts` が見張る (`.gb`・`.gbc` は FM のビューアが取らない・`gbs` は表に無い)。`FILE_KIND_EXTENSIONS.fmMusic` に 7 つとも F1 で入っている |

## 作ったもの

| 場所 | 中身 |
| --- | --- |
| `apps/fm-audio/gme/wrapper.cpp`・`build.sh` (**新規**) | ラッパー (C++・`fmgme_*`)・ビルド。下 |
| `apps/fm-audio/patches/gme-spc-state.patch`・`gme-safety.patch` (**新規**) | 上流へのパッチ 2 つ (この順に当たる)。前者は SPC の DSP とエミュレータを読む 3 つの読み取りの関数だけ。後者は fuzz が見つけた穴 (下) |
| `apps/fm-audio/engines.json`・`notices.json`・`THIRD_PARTY_NOTICES.txt`・`licenses/LGPL-2.1-gme.txt` | `gme` の上流と行・パッチの sha256・上流の `provenance` (7 文・日英) |
| `scripts/fm-audio/gme-test/` (**新規**) | `gme-engine.test.mjs`・`gme-client.mjs`・ゴールデン `golden-gme.json`・`fixtures/` (自作の 7 つの曲)・`reference.sh` (libgme 自身の経路との照合)・`native/` (`build.sh`・`harness.cpp`・`fuzz.inc`・`stock.cpp`) |
| `scripts/tests/test_fm_audio_gme.py` (**新規**) | Python の試験 (行・パッチ・ビルドの一覧・出どころ・ラッパーのポインタの検め・ページとラッパーの状態の並び・Node の試験を走らせる) |
| ページ: `gmeView.ts`・`gmeCore.ts`・`gmeState.ts`・`gmeRuntime.ts`・`gmeEngineView.ts`・`engines/gme.worker.ts`・`fmEngines.ts` の行・`fmEnvironment.ts` | 下 |
| 画面 (F2c) に足したもの (3 つだけ) | (1) チャンネルの群 `wave` の色 (`palette.ts`・`fmView.ts`・音色パネルの「表なし」の言い方)。(2) `FmEngineView.channelLabels` (曲が声に付ける名前: `Square 1`・`Triangle`・`DSP 3`)。(3) 曲 (トラック) の送り (`FmTransport` の ‹ ›・`FmSongInfo.tracks`・`load` の `track`・`EngineSession` が `track` をシークの巻き戻しの読み直しにも渡す)・翻訳 3 つ。`FmSongInfo.core` は省略できる型にした (GME にはチップの核の選びが無い) |
| 試験 (ページ) | `gmeView.test.ts`・`gmeEngine.test.ts` (本物の WASM を `GmeCore`+`EngineSession` で)・`engineSession.test.ts` (トラックが読み直しにも渡る)・`FmMusicViewer.test.tsx` (トラックの送り・声の名前)・`fmEngines.test.ts` (`.gb` が違う)・`palette.test.ts`・`fmMusicLocales.test.ts` (翻訳 92) |
| `scripts/fm-audio/source-probe.mjs` | 節 `gme` (実ブラウザで NSFE・SPC・GBS を開く・トラックの送り・本文が文字の `.nsf` の拒否・`.gb` を取らない) |
| `docs/fm-audio.md`・設計の F8 の行 | 「GME エンジン」の節・F8 は「実装済み・コミット待ち」 (✅ は付けていない) |

## ラッパーの作り

`fmgme_load(ptr, len, track)` が先頭 4 バイトで形式を決め (`gme_identify_header`)、7 つに無ければ `ERR_FORMAT`、曲番号が範囲の外なら `ERR_ARG`、失敗は曲を残さない。長さ・曲番号の個数・声の名前・テキスト (曲名・作者・ゲーム・システム・著作権・ダンプした人・コメント) は libgme の `track_info` と `voice_names` から。

- **声ごとの状態**: 古典的なエミュレータ (AY・GBS・HES・NSF・NSFE・SAP) は声ごとに自分の `Blip_Buffer` (中央・左・右) へ書く。`Voice_Buffer` (`Multi_Buffer` を継いだもの) が**声ごとに 3 つずつ持ち**、`Stereo_Buffer::mix_stereo` と同じやり方 (声の積分器の和を取ってから 16 ビットへ) で足す。声のピークがメーター、声ごとの波形の「中央を上へ抜ける回数」から音の高さ (C0 からの半音) を出す (ノイズ・DMC は鍵なし)。SPC は `Snes_Spc` が自分の DSP で混ぜるので、**512 フレームごとに DSP の 128 レジスタを読み**、ENVX・OUTX・音量でメーター、pitch・SRCN・音量を出す (SPC の鍵は pitch の `0x1000` を C4 とした**見かけの値**。画面の鍵盤はそれを光らせる)。状態は 304 語 (`fmgme_layout`)・SPC の 64 KiB の RAM は `fmgme_spc_ram` で読める (画面は使わない)。
- **マスク**: `load` の前に libgme へ渡す。`start_track` が最大 2 秒の無音を先に回し、最初の音が libgme のバッファに入った状態で返るので、始めてから黙らせると最初の 2048 サンプルが聞こえた (WASM の試験が見つけた)。マスク・ループ回数はロードをまたいで残る (シークの巻き戻しは曲を読み直す)。
- **上限**: 曲 4 MiB・`render` 8192 フレーム・`skip` 5 秒・声 32・曲の長さ 30 分。ポインタは `fmgme_alloc` のバッファの中だけ (PMD・FMP のエンジンと同じ検め)。`measure` は走査せず、ヘッダの数から計算する。
- **音の参照**: 下。

## 参照の PCM との照合 (ゴールデン)

参照は **libgme 自身の経路** (`gme_open_data`・`gme_play`・libgme の `Effects_Buffer`。ラッパーを通らない `native/stock.cpp`)。`scripts/fm-audio/gme-test/reference.sh` が、7 つの自作の曲と**上流の tarball の `test.nsf`** (実在の多声の曲: 取り出して使うだけでコミットしない) の最初の 80000 フレームを両方で作って比べる。

| | 結果 |
| --- | --- |
| 自作の AY・GBS・HES・NSF・NSFE・SAP・SPC | **1 バイトも違わない** |
| `test.nsf` (NSF の 4 声) | 差は **1 LSB 以内** (160000 サンプルのうち 566)。声ごとの積分器を別々に 16 ビットへ丸めてから足す差 |

比べるのは 1.8 秒まで: ラッパーは曲の終わりの 3 秒を小さくし、フェードは呼び出しの大きさで段が付く (libgme 自身の `set_fade` の作り) ので、フェードの区間は呼び出しの大きさが違えば 1 バイトずつは一致しない。AY の自作の曲は長さが 5 秒で、フェードは 2 秒から。ネイティブのラッパー (`harness pcm`) の PCM の sha256 と WASM の PCM の sha256 (`golden-gme.json`) は 7 つとも一致した。上流の `test/checksums` の `out.wav` の sha256 は、今のコードの demo では再現しなかった (あの表は「pre-hardening」のコミットの 3 分の出力。参照にはしない)。

## 安全の検め (★): fuzz が見つけた穴と、パッチ

曲のバイト列は 5 つの CPU のエミュレータ (6502・Z80・SM83・HuC6280・SPC700) に走らせる**他人のプログラム**。ラッパーの検め (上限・ポインタ) に加えて、**構造を意識した fuzz** (`native/fuzz.inc`: 7 つの形式それぞれの小さな正しいファイル: ヘッダ・バンク・NSFE のチャンク・HES のブロック・AY のポインタの表・SAP の行・SPC の RAM と DSP・CPU が走るプログラム) を、ヘッダの項目の特別な値・切り詰め・プログラムの乱数・複写・延長で壊して ASan+UBSan に流した。最初の 500 件で 7 つの穴が見つかった (`gme-safety.patch`):

1. **NSF の声の型の表** (`Nsf_Emu.cpp`): 16 個で、拡張音源を全部持つ曲 (29 の声) を `Classic_Emu::mute_voices_` が範囲の外へ読む (ヘッダの 1 バイトで届く)。表を 29 個以上にした (コンパイル時に数を検める)。
2. **NSFE の NEND が DATA なしで通る** (`Nsfe_Emu.cpp`): 内側の NSF のエミュレータが一度も読み込まれず、初期化されていない ROM の写像を `Nes_Cpu::run` が走る (SEGV)。`check()` は製品のビルドでは何もしないので、順序 (INFO → DATA → NEND) を本物の検めにした。
3. **AY の `get_data`** (`Ay_Emu.cpp`): ファイルが表より小さいと `file_size - min_size` が負になり、`uint32_t` で巨大になって、どんなポインタも通った。符号つきで比べる。
4. **AY のデータブロックの指す先が 0** (`Ay_Emu.cpp`): `get_data` が 0 を返し、`memcpy` が null から走った。
5. **AY のレジスタの番号が未初期化** (`Ay_Emu.cpp`・`Ay_Apu.cpp`): アドレスを選ぶ前にデータを書くと、前の曲か未初期化の値でレジスタの配列に書いた。曲の始めに 0 に・範囲の外の番号は何もしない。
6. **HES と GBS の `pc` が 16 ビットを越える** (`Hes_Cpu.cpp`・`Gb_Cpu.cpp`): `uint_fast16_t`/`unsigned` で、メモリの端を走り抜けたコードが `code_map[9]` 以降 (写像は 9 個) を読む。実機の PC は 16 ビット (`r.pc` に戻すときも 16 ビット)。ループの頭で 16 ビットに丸めた。
7. **NSF の `pal_only` が未初期化の bool** (`Nsf_Emu.cpp`): コンストラクタで初期化。

**種を変えて流し直した結果は「検証」の節。** 変異 (下) で、穴を塞いだ修正 7 つのそれぞれを元に戻すと fuzz が当たることを確かめた。

## 試験

(結果は「検証」の節)

## 検証

(書き足す)

## 見られなかったこと

- **聴き取り**: 実機 (HTTPS) の耳での確認は F13。ゴールデンは libgme 自身の経路との一致と、自作の曲の内容で固めた。
- **実在の曲**: この機械にあるのは上流の `test.nsf` だけ (参照の照合に使った)。NSFE・SPC・HES・GBS・AY・SAP の実在の曲では流していない。自作の曲は 1 つの声か数個の声で、拡張音源 (VRC6・N163・FDS・MMC5・VRC7・FME-7) は fuzz が通る (ヘッダの chip の項目と乱数のプログラム) だけで、鳴らして聴いてはいない。HES の ADPCM・SPC のエコーも同じ。
- **SPC のシーク**: libgme の `skip` は長いとき声を黙らせて進める (SPC では KOFF の再発行で、精度が下がると libgme が書く)。シークの後の SPC の音が、頭から流した音と細部で違うことがありうる。測っていない。
- **SPC の鍵**: 見かけの値 (pitch の `0x1000` を C4)。サンプルの基本周波数は曲のデータにあり、読んでいない。
- **フェードの区間は呼び出しの大きさで 1 バイトずつは一致しない** (libgme の作り)。
- **`.m3u`**: 付属ファイルとして読まない (曲の長さ・曲名・ループの長さを持つが、設計の拡張子の表の外)。曲の名前は NSFE の `tlbl` と SPC の id666 などファイルの中のものだけ。
- **実機での HTTPS・Safari**: F13。

## 取り込み (2026-11-20)

写し `~/fm-f8` (土台は `95ac1113`) の未コミットの作業を、その後の F14a〜F14c・F12 の入った HEAD に 3-way で当てた。衝突した 15 ファイルは、JSON (`engines.json`・`notices.json`) は HEAD の内容に `gme` の項目を足す形で作り直し、`THIRD_PARTY_NOTICES.txt` は `fm_audio.py notices` で書き直し、テストと型は両方の内容を足した (`FmEngineFiles`・`FmChannelGroup`・パレット・`FM_ENGINES` の行・拡張子の表)。

写しの試験に、一度も走っていなかったものがあった (WASM が無いと `skipIf` で飛ぶ・Node の試験は子の環境で 2 件落ちたまま)。全エンジンを作って流して直した:

| 試験 | 直したこと |
| --- | --- |
| `gme-engine.test.mjs` マスク | 期待が違った。読み込み**前**に渡したマスクは最初から無音 (ラッパーの設計どおり)。読み込み**後**に掛けると libgme が先に混ぜた約 2048 フレームの分は残り、第 2 バッファから無音。「読み込み後に掛けた結果と読み込み前に掛けた結果が同じハッシュ」という前提を、この 2 つの確かめに替えた。もう 1 件 (29 声) は前の試験が掛けたマスクが残っていた連鎖で、同じ原因 |
| `gmeEngine.test.ts` (2 件) | 種の NSFE には作者の chunk が無い (システム名だけ)。曲のあとに seek する前に `drain()` が要る |
| `FmMusicViewer.test.tsx` | `fakePage` が PMD の状態レイアウトを渡していたので声が読めず、チャンネルが並ばなかった。`fakePage` に `engine` を足して GME のレイアウトを渡す |
| 翻訳キーの数 | 141 |
| `serverThumbnailExtensions.test.ts` | F12 で SHARED に足した `bgm` `mdx` の分 (F12 のとき流していなかった) |
| `registry.test.ts` | GME の 7 拡張子を取る行に替えた (`nsf` は未対応のリストから外す) |

検証: GME の Node の試験 39 件・`FmMusic/`+`src/utils`+`Viewers/__tests__`+locales の vitest 84 ファイル・1,006 件・eslint 0・`tsc -p tsconfig.app.json --noEmit` 0・`fm_audio.py check` OK・Python の `test_fm_audio*.py` 333 件中 1 件が `check muc` (エンジンを指定した検めは**部分ビルドの束**の通知と比べる作りで、全エンジンの束では落ちる。この取り込みの前からの癖)。耳の確認は F13。
