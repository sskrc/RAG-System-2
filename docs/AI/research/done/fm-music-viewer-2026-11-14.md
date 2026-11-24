# FM 音源系ファイルのビューア (FMDSP 風): 形式・コア・プレイヤー・組み込みの制約 (2026-11-14)

> **2026-11-24 に done へ** (`open-docs-cleanup-2026-11-24.md`、利用者の指示「今の状態が正しい・必要なものだけ・利用者の操作が要るものだけ残す」): 方針の残りは行わないか、`user-actions-2026-11-24.md` の U10 (耳での確認・M3・M5・M9)。


> 注 (2026-11-15): ここに出る `ui-kit` (`apps/ui-kit`・`@sskrc/ui-kit`) は、2026-11-14 に解体した (AI-Router の `ui-kit-dissolution-2026-11-14.md`)。中身は各リポジトリが自分の部品として持ち、`sskrc/ui-kit` はアーカイブした。以下は書いた日の事実で、直していない。

この文書は**事実だけ**を書く調査です。直し方・推奨は書きません (方針は別の `plan/open/` の文書で決める)。
記号: **【事】** = 出典で確かめた事実、**【推】** = 推定 (出典に直接は無い、または確かめていない)。
出典は文末の一覧 `[S1]`… を参照。調べた日は 2026-11-14 (GitHub の日付は `gh api` が返した `pushed_at` / `created_at`)。
このセッションでは**ライブラリを RAG-System に入れていない**・`vendor`/`public`/`package.json` も触っていない・
ビルドの試しはしていない (この機械に `emcc` が無い。`cmake`・`rustc`・`node` はある)。

## 1. 要望

- FMDSP のようなもの。**楽器 (音色) も表示**してほしい。
- **なるべくオリジナルに近い音**で鳴ってほしい。
- **なるべく多くのファイル形式**に対応してほしい。

FMDSP そのものについて確かめられたこと:

- 【事】FMDSP は **MS-DOS (PC-98) 用**の「Music Driver FMP / Music Driver P.M.D. に対応したリアルタイムディスプレイ & 曲データセレクタ」。
  Vector の掲載は FMDSP0.85b (fmds085b.lzh、1995-09-26)・作者 HypS。対応ドライバは **FMP と PMD の 2 つだけ** [S1]。
- 【事】画面: 17ch のレベルメーター (FM×6・SSG×3・RHY×6・ADPCM×1・FMex×1)・10ch の鍵盤表示 (FM×6・SSG×3・ADPCM×1)・
  キー/音色**番号**/デチューン/ゲートタイム (概算) の数値・スペクトラムアナライザ。X68000 の MMDSP を手本にし、MMDSP の機能の一部は無い [S1]。
  → FMDSP が出すのは**音色の番号**で、音色のパラメータ (AR/DR など) は出さない (Vector の説明の範囲)。
- 【事】「Windows の FMDSP」は今回の調査で**見つからなかった** (Vector の FMDSP は DOS 版)。mml-guide は FMDSP と MSDP を
  「曲を選びやすい画面と、ピアノ表示などのビジュアライザを持つ別のプレイヤー」と書く (検索結果の要約のみ。本文は取得していない) [S2]。
- 【事】FMDSP の画面を再現したものが 98fmplayer の `fmdsp/` にある (後述 §4・§6)。
- 【未確認】FMDSP の配布物 (lzh) の中の文書は取得していない。Vector のページの説明までが事実。

## 2. 対象にしうる形式の表

「競合」の列は **RAG-System の実物** (`@sskrc/ui-kit` 0.3.0 の `src/utils/fileExtensions.ts` の `FILE_KIND_EXTENSIONS`、`apps/backend-rs/core/src/media_types.rs` の `FORMATS`、
`fileUtils.ts` の `ROM_SYSTEMS`) を `grep` した結果 (2026-11-14 の作業ツリー)。拡張子の表は **ui-kit の側にある** (§8 を参照)。

### 2.1 PC-98 / PC-88 / X68000 のドライバ (FM 音源の演奏データ)

| 形式 | ドライバ | 機種・チップ | 拡張子 | 仕様・実装の公開 | 競合 (RAG-System の表) |
| --- | --- | --- | --- | --- | --- |
| PMD | Professional Music Driver (KAJA / 梶原) | PC-98 (OPN / OPNA)・PC-88・X68000・FM TOWNS ほか (foo_input_pmd の説明) [S3][S8] | `.m` (OPN 3FM+3SSG モノ)・`.m2` (OPNA 6FM+ADPCM+リズム、ステレオ)・`.mz` (PPZ8 など) [S3]。`.m26`/`.m86` は PMD のものとする資料 [S10] と「PLAY6 (FMP 系)」とする資料 [S7] で**食い違う** | 【事】実装は多数公開 (§4)。ドライバ本体のソースを作者が公開しているとする二次資料あり [S22]。仕様書は未確認 | **競合なし** (`m`・`m2`・`mz`・`m26`・`m86` は表にも `FORMATS` にも無い)。【推】実ファイルとしては `.m` が MATLAB / Objective-C のテキストでありうる (現行のテキスト表にも `m` は無く、今は 8 番のフォールバックで内容判定) |
| PMD の PCM バンク | PMD | OPNA の ADPCM-B / 86 ボード / SSG / PPZ8 [S5] | `.ppc` (ADPCM)・`.p86` (86 ボード)・`.pps` (SSG PCM)・`.pzi`/`.pvi` (PPZ8) [S5] | 同上 | `.ppc`・`.p86`・`.pzi`・`.pvi` は競合なし。**`.pps` は Office の `documents` (スライドショー) が使っている** |
| FMP (旧形式) | FM Sound Driver / FMP (Guu) | PC-98 OPN/OPNA [S4] | `.opi` (OPN)・`.ovi` (OPNA)・`.ozi` (PPZ8)・サンプルは `.pvi` [S4] | 【事】実装は 98fmplayer が逆解析で持つ [S6]。公式仕様書は見つからず | **競合なし** |
| FMP7 | FMP v7 | PC-98 / PC-88 | 曲データの拡張子は**確かめられず**。音色は `.mwi`、サンプルは `.owi`/`.pwi` [S4]。FM-SoundConvertor が `.mwi` を FMP の音色として扱う [S24] | 98fmplayer は FMP7 を対象にしない (PLAY6 までか) [S6]。MDPlayer の対応表にも無い [S12] | `.mwi`/`.owi`/`.pwi` は競合なし |
| MUCOM88 | MUCOM88 (古代祐三 / Open MUCOM88 は onitama) | PC-88 (OPNA)。Z80 コードのドライバを Z80 エミュレータで実行する構成 [S13] | `.mub` (バイナリ)・`.muc` (MML) [S13] | 【事】ソース公開 (CC BY-NC-SA 4.0、§4)。MDPlayer は `.muc` v1.5 のみ対応・`.mub` は「TBD」 [S12] | **競合なし** |
| MXDRV | Music Driver X | X68000 (YM2151 + MSM6258 ADPCM) | `.mdx` + 付属 `.pdx` (ADPCM) [S11] | 【事】mdxmini (GPL-2.0) と mdxtools (GPL-3.0)・chipstream の `soundlog` (MIT) が読む [S11][S23] | **競合なし** (RAG-System の表に `mdx` は無い)。【推】`.mdx` は MDX (Markdown + JSX) のテキストとしても実在する |
| MNDRV / NRD ほか | MNDRV (`.mnd`)・NRTDRV (`.nrd`) | X68000・PC-88 ほか | `.mnd`・`.nrd` | 【事】MDPlayer の対応表に `NRD`・`MND` がある [S12]。仕様書は未確認 | 競合なし |

### 2.2 レジスタ書き込み列・ゲーム音楽の形式

| 形式 | 由来 | チップ | 拡張子 | 仕様・実装の公開 | 競合 |
| --- | --- | --- | --- | --- | --- |
| VGM / VGZ | VGMPlay / vgmrips | SN76489・YM2612・YM2151・YM2203/2608/2610・YM3812/YMF262・AY8910 ほか数十種 [S15] | `.vgm`・`.vgz` (gzip) | 【事】仕様と実装 (libvgm・soundlog) が公開 [S15][S23]。仕様ページ (vgmrips) は bot 避け (Anubis) で本文を取れなかった | **競合なし** |
| S98 | S98 (PC-98 系のレジスタログ) | PSG・OPN・OPN2・OPNA・OPM・OPLL・OPL・OPL2・OPL3・AY・SN76489 (v3 の機器番号) [S15] | `.s98` | 【事】libvgm が v1〜v3 を実装 [S15]。98fmplayer は S98 を**書き出す** (`libopna/s98gen.c`) [S6] | **競合なし** |
| GYM / DRO / XGM | Genesis の log・DOSBox の OPL log・Sega の XGM | OPN2・OPL・PSG | `.gym`・`.dro`・`.xgm` | 【事】libvgm (GYM・DRO) [S15]・libymfm.wasm (XGM) [S16] | `.xgm` なし。`.dro` なし。`.gym` なし |
| KSS・MuSICA・MGS・MPK・MoonBlaster・OPLL driver | MSX の音楽 | PSG・SCC・**MSX-MUSIC (OPLL)**・**MSX-AUDIO (Y8950)** | `.kss`・`.bgm`・`.mgs`・`.mpk`・`.mbm`・`.opx` | 【事】libkss (ISC。ただし `kss-drivers` 部分は同じ許諾ではない) [S19]。GME の KSS は「FM を扱わない」[S21] | 競合なし |
| NSF / NSFE / HES / GBS / SPC / AY / SAP | NES・PC-Engine・Game Boy・SNES・ZX Spectrum・Atari | FM 音源は NES の VRC7 (OPLL 系) だけ。ほかは PSG・PCM 系 | `.nsf`・`.nsfe`・`.hes`・`.gbs`・`.spc`・`.ay`・`.sap` | 【事】game-music-emu (LGPL-2.1) が AY・GBS・GYM・HES・KSS・NSF/NSFE・SAP・SPC・VGM/VGZ を持つ [S21] | 競合なし (`.gbs` は Game Boy の `ROM_SYSTEMS` に無い) |
| Furnace `.fur` | Furnace tracker | OPN/OPNA/OPM/OPL/OPLL ほか多数 [S20] | `.fur` | 【事】形式の文書 `papers/format.md` が公開 [S20]。ライセンスは GPL-2.0+ が大半 (ASIO を有効にすると GPLv3) | 競合なし |
| DefleMask `.dmf` | DefleMask | Genesis (OPN2)・SMS・GB ほか | `.dmf` | 【事】Furnace が読み書きする [S20]。【推】zlib 圧縮 (Furnace は先に zlib を試す [S20])。中身の署名は `DIV_DMF_MAGIC` (16 バイト) を書き出す (`dmf.cpp`) [S20] | **競合あり**: `trackerAudio` (`'dmf'`) = libopenmpt の **X-Tracker の DMF** (`ui-kit` の `fileExtensions.ts` 182 行)。中身で見分ける仕組み (Registry の `sniff`) はある |
| DX7 `.syx` | Yamaha DX7 (6 オペ) | OPS (YM21280)。**ymfm は未実装** (予定のみ) [S14] | `.syx` | 【推】32 ボイスの bulk dump は 4104 バイトで公開仕様 (今回 URL 未取得)。mdxtract が MDX/PMD の音色を DX7 の sysex に変換する [S24] | **競合なし** (MIDI は `.mid`/`.midi` だけ) |
| 音色ファイル | `.tfi`・`.dmp`・`.opm` (VOPM)・`.ins`・`.bnk`・`.y12` | OPN/OPN2/OPM/OPL | 同左 | 【事】vgm2x が `.opm`・`.dmp`・`.tfi`・`.ins`・`.y12` を扱う表を持つ (実装は `.opm` への書き出しのみ ☑) [S24]。MDPlayer は `.tfi` を書く [S12]。Furnace は `.dmp` を読み書き [S20] | **競合なし** (表に無い)。【推】`.ins`・`.bnk` は他の形式 (AdLib・MIDI 音色など) でも使われる |

補足 (【事】): ffmpeg 8.0.1 (この機械) は `libgme` と `libopenmpt` の demuxer を持つ (`ffmpeg -demuxers`)。
バックエンドの `FORMATS` の `audio(...).convert()` の行は ffmpeg の変換に渡る (`media_types.rs`)。
この表の形式は `FORMATS` に**1 つも無い**ので、今はサーバーのメタデータ (曲名など)・サムネイル・変換・RAG の対象にならない。

## 3. エミュレータのコアの比較

| 名前 | チップ | 精度 | ライセンス | WASM | 出典 |
| --- | --- | --- | --- | --- | --- |
| **ymfm** (Aaron Giles) | YM2149・YM2151・YM2164・YM2203・**YM2608**・YM2610/B・YM2612・YM3438・YMF288・YM3526・Y8950・YM3812・YMF262・YMF278B・YM2413・YM3806・YM2414。YM21280 (DX7) などは未実装 | 「**100% の桁の正確さは目標でない**」「(聞いて) 区別がつかない精度」。サイクル正確ではない。完全に近づけたいなら Nuked を、と README が書く。クロックに依存しない (`generate()` を回す・OPNA 7.9872MHz なら約 55.5kHz。**外で再サンプルが要る**) | **BSD-3-Clause** (GitHub の判定も同じ)・最後の push 2026-07-27 | 自前の WASM は無いが、libymfm.wasm・chipstream・98fmplayer 以外の多くが使う | [S14] |
| **Nuked-OPN2** | YM3438 (YM2612 互換) だけ | ダイショットの解析にもとづくサイクル正確 (SSG-EG・CSM・未文書のレジスタ) | **LGPL-2.1** | libvgm が収録 (CMake で ON/OFF)。Chip Player JS のビルドで有効かは未確認 | [S18][S15] |
| **Nuked-OPM** | YM2151/YM2164 | サイクル正確 | LGPL-2.1 | 同上 | [S18][S15] |
| **Nuked-OPL3** | YMF262 | 高精度 | LGPL-2.1 | 同上 | [S18][S15] |
| **Nuked の OPN/OPNA (YM2203/YM2608)** | **見つからなかった** (README・リポジトリ一覧に無い) | — | — | — | [S18] |
| **fmgen** (cisc) | OPN/OPNA/OPM | 近似 (PMDWin・MUCOM88 Windows・M88 が使う) | **独自**: ソースは**フリーソフトでの配布に限る・商用ソフト (シェアウェア含む) に入れるには事前に作者の合意・文書の改変禁止・出典明記** (GPL とは非互換と QuuBee が明記) | QuuBee の WASM に入る | [S13][S22] |
| **MAME の YM2608 (`fmopn.c`)** | YM2203/2608/2610 | 古い MAME の core。ADPCM の**リズム ROM を埋め込み** (libvgm の `fmopn_2608rom.h`: 「チップの出力から作ったデータ・実機の YM2608 で 100% 正しい出力になることを確認」) | **GPL-2.0+** (libvgm の `fmopn.c` ヘッダ) | Chip Player JS の WASM に入る | [S15][S17] |
| **libopna** (98fmplayer の自前 core) | YM2608 / YMF288 | FM は 55467Hz で作り、「限られた条件で実機とビット一致」(ステレオ・ALG≥4)。エンベロープは AR≥21 の時だけ一致。SSGEG・ハードウェア LFO は**未対応**。SSG は 249600Hz で作って sinc で落とす。ADPCM は「不正確」 | **BSD-2-Clause** (Takamichi Horikawa) | w-dee の WASM (後述) | [S6] |
| **emu2149** | YM2149 (SSG/PSG) | 近似 | MIT | — | [S19] |
| **emu2413** | YM2413 (OPLL) | — | MIT | — | [S19] |
| **emu8950** | Y8950/YM3526/YM3812 | — | MIT | — | [S19] |
| **libvgm の収録** | 上の MAME・Nuked・emu2149/2413 ほか (CMake で core ごとに ON/OFF) と ymfm (OPZ だけ) | core を選べる | 全体の LICENSE ファイルは**無い**。core ごとに GPL-2.0+ (MAME 由来)・LGPL-2.1 (Nuked)・BSD-3 (ay8910 の MAME) ・MIT (emu2149) | Chip Player JS が Emscripten でビルド | [S15][S17] |
| **GME (game-music-emu)** | AY・GBS・GYM・HES・KSS・NSF・SAP・SPC・VGM | 軽い。「MAME の YM2612 を使うと GPL v2+」 | LGPL-2.1 | Chip Player JS・他多数 | [S21] |

【事】ライセンスのまとめ: BSD/MIT で済むのは ymfm・libopna・emu2149 系。LGPL は Nuked と GME、GPL は MAME 由来と mdxmini・PMDWin 系・Furnace・MDPlayer、
fmgen は独自 (フリーソフト限定)。RAG-System の**リポジトリ直下に LICENSE ファイルは無く**、README にもライセンスの記述は無い。
既存の GPL 系の同梱: EmulatorJS の core (Release の束)・eSpeak NG (AI 側)。クレジットは `about` に足す慣習 (`docs/AI/prs/tts-languages-2026-10-24.md`)。

## 4. ドライバ/プレイヤーの実装

| 名前 | 対象 | 方式 | ライセンス | WASM・Web | 保守 | 出典 |
| --- | --- | --- | --- | --- | --- | --- |
| **98fmplayer** (myon98) | PMD・FMP (PLAY6)。PMD の PPS・P86 は**未対応**、PPZ8 は一部 | **ドライバの再実装 (C99)** + libopna。FMDSP 風の描画 `fmdsp/` (ソフトウェアの 640×400 描画) と音色表 `tonedata/` を持つ。リポジトリ内に `fmdriver/fmdriver_pmd.c` (約 6100 行)・`fmdriver_fmp.c`・`ppz8.c` | **BSD-2-Clause** | 下の w-dee 版 | 最後の push 2024-07-23・★142・作者の説明は「実験中で PMDWin・WinFMP よりずっと悪い」 | [S6] |
| **98fmplayer-webasm** (w-dee) | PMD (`.m .m2 .mz`)・FMP (`.opi .ovi .ozi`)・PLAY6 (`.m26 .m86`)。付属 `.ppc`・`.pvi/.pzi`。P86・PPS・文字どおりの `.ppz` は「未対応と表示」。**ZIP** (Store/Deflate) と複数ファイルの選択 | 98fmplayer の C を Emscripten 4.0.10 でビルド。**Dedicated Worker** が WASM・ZIP 展開・再サンプル・先読みを持ち、**AudioWorklet** に PCM を MessageChannel で渡す。SharedArrayBuffer・pthread・Emscripten の仮想 FS は使わない。fmdsp の描画も Worker で、PCM ブロックと**同じ世代番号**の絵だけが Canvas に出る (音と絵がずれない作り)。WASM は **553,923 バイト** (デモの `fmplayer-core.wasm` を `curl -I` で確認)。**ym2608 の ROM は含めない**。ROM が無いとリズムだけ無音 | 98fmplayer は BSD-2。**この移植のリポジトリには LICENSE ファイルが無い** (GitHub の API が 404)。README は「98fmplayer は BSD-2-Clause のまま」「再配布の結論は技術的な確認で法的助言ではない」と書く | デモ https://w-dee.github.io/98fmplayer-webasm/ (HTTP 200 を確認)。ビルドは Node 18+・CMake 3.20+・Emscripten 4.0.10・`npm run build` | **2026-07 に作られた新しいリポジトリ**: 最初のコミットが 2026-07-21、コミット約 10 個、★1、最後の push 2026-08-04。Playwright・byte 一致のテストを持つ | [S7] |
| **pmdmini-rs** (vbxq) | PMD (`.m .m2 .m26 .m86`・`.mz`)。同じフォルダの `.PPC .PPS .PZI .PVI .P86` を大文字小文字を無視して読む | **Rust のクリーンルーム再実装** (PMDWin のソースは含まない・「観察した動き」から作った)。ymfm の表とアルゴリズムの移植を含む。GUI あり | **AGPL-3.0-only** (+ ymfm の BSD-3 の表示・Shinonome フォントは Public Domain) | https://pmdmini.celeste.gg (trunk でビルド、WASM)。`cargo check --target wasm32-unknown-unknown` | 最後の push 2026-08-06・コミット約 40・★8。直近のコミットに「SSG の混ぜ方を下げて FM とのバランスを調える」 | [S10] |
| **foo_input_pmd** (stuerp) | PMD (`.m .m2`) | **PMDWin 0.52 を C++ に大改造**した PMD ドライバ (`PMD/PMD.cpp`・`PMDFM.cpp`・`PMDSSG.cpp`・`PMDRhythm.cpp`・`PPZ8.cpp`…) + **ymfm** の `ymfm_opn` を同梱 (`opna.cpp`) | リポジトリは **MIT** (Peter Stuer)。【推】ただし元が PMDWin (GPL-2 + 追加条件 [S10]) なので、MIT と書けるのかは確かめていない | Windows 専用 (`WCHAR`・`MAX_PATH` を使う)。Web の移植は見つからず | 最後の push 2026-01-08 | [S8] |
| **PMDWin / pmdmini** (mistydemeo/gzaffin) | PMD | PMDWin (C60) + fmgen の C++ を SDL 無しで呼べるようにした C ライブラリ。API: `pmd_init`・`pmd_is_pmd`・`pmd_setrate`・`pmd_play(path, path_to_samples)`・`pmd_renderer`・`pmd_get_tracks`・`pmd_get_current_notes`・`pmd_get_title`/`pmd_get_compo` (Shift_JIS) | リポジトリに LICENSE ファイルが**無い**。`pmdwin.cpp` の冒頭は「P.M.D. 4.8 by M.Kajihara / Windows converted by C60」。PMDWin は **GPL-2 + 追加条件** (pmdmini-rs の NOTICE、Elrinth の README は「pmdmini / PMDWin は GPLv2 以降」) [S10][S29]。FM は fmgen (上の独自条件) | 見つからず (wothke の webMDX の「PMD 側」は未確認) | mistydemeo/pmdmini の最後の push 2022-10-04 | [S9] |
| **webMDX** (wothke) | MDX + PDX と PMD (`.m`)。mdxmini と pmdmini の Web 版 | 「JS の中で mdxmini / pmdmini のエミュレーションを動かして音を作る」。出力は **ScriptProcessorNode** | 記載なし (ページは著作権表示だけ) | https://www.wothke.ch/webMDX/ ・ソースは Bitbucket (取得できず) | 日付は未確認 (2018 の著作権表示) | [S27] |
| **mdxmini** (BouKiCHi → gzaffin) | MDX + PDX | mdxplay-070206 をライブラリにしたもの。YM2151 の自前コア (`ym2151.c`・`mdx2151.c`)・PCM8 (`pcm8.c`)。API: `mdx_open`・`mdx_calc_sample`・`mdx_calc_log` (レジスタ書き込みの **NLG** ログ)・`mdx_get_tracks`・`mdx_get_current_notes` | **GPL-2.0** (README の「リンクしたら GPL2 に従う」) | Chip Player JS が Emscripten でビルドして `.mdx` を再生 | gzaffin の最後の push 2026-09-19 (元の BouKiCHi のリポジトリは見つからない) | [S11][S17] |
| **MDPlayer** (kuma4649) | VGM/VGZ・NRD・XGM・S98・MID・RCP・NSF・HES・SID・MDR・MDX・MND・MUC (v1.5 のみ)・MUB (TBD)。**PMD・FMP は表に無い** | MXDRV・MNDRV・MUCOM88・NRTDRV・MoonDriver などを移植 + fmgen/MAME/Nuked 系。実機 (SPFM・GIMIC・SCCI) の出力 | **GPL** (README) | Windows (.NET Framework 4.5) 専用 | 最後の push 2026-10-15 | [S12] |
| **PMDDotNET / mucomDotNET / mml2vgm** (kuma4649) | PMD→(VGM 等)・MUCOM88→・MML→VGM | C# のドライバ移植 (データを走らせて VGM のレジスタ列を作る) | 3 つとも GPL-3.0 | — | PMDDotNET 2025-12-20・mucomDotNET 2026-01-17・mml2vgm 2026-11-08 | [S12] gh |
| **Open MUCOM88** (onitama) | MUB・MUC | 元の PC-88 用 Z80 ドライバを **Z80 エミュレータ (Kuwahara) で実行**し、FM は fmgen。コマンドライン版・SDL 版・HSP プラグイン | **CC BY-NC-SA 4.0** (非営利・継承)。サンプル曲と付属データ (`mucompcm.bin`・`voice.dat`) は株式会社エインシャントの古代祐三氏の提供で、出典表記の依頼つき。fmgen は上の独自条件 | `mucom88-js` (npm、Okazaki 氏。GitHub 上のライセンス判定なし) がある (中身は未確認) | onitama 最後の push 2026-09-12 | [S13][S19] |
| **libkss / libkss-js / msxplay-js** (Okazaki) | KSS・MuSICA・MGS・MPK・MoonBlaster・OPLL driver | ISC。ブラウザ用の npm パッケージ (ES module、2.0.0) | ISC (`kss-drivers` は別) | あり (npm) | 2026-10-10 | [S19] |
| **libvgm** (ValleyBell) | VGM・S98・DRO・GYM | プレイヤー + core 群 (§3) | core ごと (§3) | Chip Player JS が使う | 2026-11-04 | [S15][S17] |
| **libymfm.wasm** (h1romas4) | VGM/VGZ・XGM (YM2149・2151・2203・2413・**2608**・2610・2612・3526・Y8950・3812・262・278B + MAME の SN76489 ほか) | ymfm の Rust + WASM。低水準 (チップ直) と高水準 (VGM シーケンサ) の 2 つの面。**YM2608 の ADPCM ROM は未対応 (README の TODO)** | **BSD-3-Clause** | https://chipstream.netlify.app/ (デモ)。AudioWorklet・SharedArrayBuffer は TODO。Safari では SAB がうまく動かない | 最後の push 2024-01-24 (古い)。その後継は chipstream | [S16] |
| **chipstream / soundlog** (h1romas4) | VGM/VGZ の解析・生成、**MDX/PDX → VGM の変換** (feature `mdx`)。chipstream は VGM/MDX を PCM にするライブラリ | Rust。chipstream は YMFM のチップを常に含める | soundlog は **MIT** (crates.io 0.16.0)。リポジトリは「crate ごとに LICENSE」 | WASM かは未確認。デスクトップ (GPUI) と GStreamer plugin | 最後の push 2026-11-14 | [S23][S26] |
| **Chip Player JS** (mmontag) | `.vgm .vgz .s98 .dro .gym` (libvgm)・`.mdx` (mdxmini)・GME 系 (`ay gbs hes kss nsf nsfe spc`)・XM/MOD/IT など (libxmp)・MIDI・SID・GSF/USF・V2M。**PMD・FMP・MUB・NRD は無い** | libvgm・GME・mdxmini などを 1 つの `chip-core.wasm` に Emscripten で束ねる (`scripts/build-chip-core.js`) | 全体は **GPL-3.0** (README: 一番厳しいライセンスに合わせる。`src/` は MIT) | https://chiptune.app (サーバーの API 付き) | 最後の push 2026-11-13・★509 | [S17] |
| **QuuBee** (msonrm) | PC-98 のフリーソフト一式 (`.m` も) | **NP2kai (PC-98 エミュレータ) を WASM にし、KAJA 公開のソースからビルドした PMD ドライバ**を実機と同じく走らせる。FM は fmgen。リズム音源は「元は著作権があるため」代替を使う。「実機とは少し違う」と作者が書く | 作者の部分は MIT。**配布物は GPL 無しの寛容ライセンスの集合体** (BSD・MIT・fmgen 独自) | https://quubee.pages.dev (COOP/COEP のヘッダ付き)・GitHub `msonrm/quubee`・★16 | 最後の push 2026-10-09 | [S23] |
| **Furnace** | `.fur`・`.dmf`・`.dmp`・`.dmw` と多数のチップ | tracker 本体 (ImGui)。**Web 版・ライブラリとしての公開は見つからず** (CMake に Emscripten の分岐は見つからない)。`fileOps` に PPC・PPS・P86・PVI・PZI・PDX の**サンプルバンクの取り込み**がある | GPL-2.0+ が大半 | なし | 2026-11-11・★3917 | [S20] |

【事】crates.io (`cargo search`・`cargo info`、2026-11-14) に **PMD・FMP・S98・MDX・MUB を読む crate は無い** (`pmd`・`mdx` は別物)。
あるのは `soundlog` (MIT、VGM + MDX→VGM)・`ymfm-sys` (BSD-3、ymfm の FFI)・`gme`/`game-music-emu` (MIT AND LGPL-2.1+、GME の FFI)・
`oplon` (MIT、OPL2/3 の no_std 実装)・`opl-emu` (GPL-3.0)・`nuked-opl3`/`opl3-rs`・`oxideav-nsf` (MIT)・`spc_tag`。

## 5. 原音に近づける問題

### 5.1 PC-98 の YM2608 のリズム音源 (ROM) と ADPCM

- 【事】YM2608 のリズム 6 音 (バスドラム・スネア・トップシンバル・ハイハット・タム・リムショット) は**チップ内蔵の ROM** (8192 バイト) のサンプル。
  ymfm は内蔵 ROM の位置 (`0x0000〜0x1fff` の区間) だけ決めて、**中身は呼び出し側 (`ymfm_external_read`) に任せる** (`ymfm_opn.cpp`: 「ADPCM percussion sounds; these are present in an embedded ROM」)。
- 【事】ROM の入れ方は実装ごとに違う:
  - 98fmplayer: MAME 形式の `ym2608_adpcm_rom.bin` を**ユーザーが置く** (GTK は `~/.local/share/98fmplayer/`、Win32 は exe のフォルダ) [S6]。
  - 98fmplayer-webasm: **同梱しない**。ROM は「ちょうど 8,192 バイトの `ym2608_adpcm_rom.bin` をユーザーが持ち込む」。無いとリズムだけ無音。「Yamaha の ROM・独自の PC-98 のフォント ROM・権利が曖昧な古い曲は同梱していない」と README が書く [S7]。
  - foo_input_pmd: 設定したフォルダの `ym2608_adpcm_rom.bin` を優先し、無ければ `2608_bd.wav`・`2608_sd.wav`・`2608_top.wav`・`2608_hh.wav`・`2608_tom.wav`・`2608_rim.wav` (または `2608_rym.wav`。44.1kHz・16bit・モノ) を読む [S8]。
  - MDPlayer: 44.1kHz・16bit・モノの WAV 6 つを**ユーザーが作る** (ROM は同梱しない) [S12]。xmplay の PC-98 plugin も ROM か `2608_*.WAV` を DLL の隣に置く [S29]。
  - QuuBee: 「元は著作権があるため」代替のリズム音源を同梱 [S23]。
  - **libvgm**: 8KB の ROM を**ソースに埋め込み**。「チップの出力から作った。内部の ROM は読めない。実機の YM2608 で 100% 正しいと確かめた」と注記 (`fmopn_2608rom.h`) [S15]。
- 【事】ROM の著作権について、各プロジェクトが引いた一次の根拠は今回見つからなかった。**配布してよいかは確かめられていない** (QuuBee の「著作権がある」は作者の判断の記述)。
  上の実装の大半が「ユーザーが持ち込む」か「代替を作る」形を取っている、という**現状の事実**までが言える。
- 【事】ADPCM-B (OPNA の PCM) について 98fmplayer の作者は「実機の YM2608 は、手元のどの YM2608 エミュレータよりも低いサンプリングレート/解像度で ADPCM をデコードしているようだ。ただし DRAM の接続がうまくいかず確かめきれていない」と書く [S6] (= **実機に近い ADPCM のエミュレーションは、確立した答えがまだ無い**)。
- 【事】PMD の PCM バンクは「曲のヘッダが名前を指し、**同じフォルダに置く**」(mml-guide: 「PPC は .MML/.M と同じフォルダに必ず要る」) [S5]。foo_input_pmd は `.PPC`・`.PPS`・`.PPZ` のファイル名を曲から読み、検索パス (`_SearchPath`) から探す (`PMD.cpp`) [S8]。
  knurek の資料は「`.M2` はそのパックが無いと鳴らない」と書く [S3]。FMP も `.PVI` を曲と同じフォルダに置く (modland の整理でもそうしてある) [S4]。

### 5.2 実機との違いが出る所 (出典が言う範囲)

- 【事】**SSG と FM の音量バランス**: 98fmplayer-webasm は「PMD の FM volume-down (`/DF`) の初期値を 16 にし、OPNA の SSG のアナログ模擬を 0.0dB (PC-9801-86 の基準)」にしている。曲側の `#VolumeDown` が上書きする (CHANGES.md)。pmdmini-rs は直近のコミットで「SSG のゲインを下げて FM とのバランスを良くする」。
  → バランスはドライバの既定値と実装者の調整で変わる。
- 【事】**SSG の作り方**: 98fmplayer は 249600Hz で作って sinc で落とす (矩形波を線形補間しない)。ymfm は SSG を内蔵 (`ymfm_ssg`) するが出力レートの変換は呼び出し側の仕事 [S14]。
- 【事】**FM の LFO・SSG-EG**: 98fmplayer の libopna は**ハードウェア LFO と SSGEG が未対応**・CSM 未対応 [S6]。ymfm は LFO (`lfo_am_offset` ほか) を持つ。Nuked-OPN2 は SSG-EG・CSM まで [S14][S18]。
- 【事】**出力のサンプリング周波数の変換**: OPNA の FM は 7.9872MHz/144 = 約 55467Hz [S6][S14]。ブラウザ側 (通常 48000Hz か 44100Hz) へ**必ず再サンプルが要る**。98fmplayer-webasm は Worker の中で streaming の再サンプル (`libsamplerate` を vendor に持つ) をする [S7]。
- 【事】**実機の出力フィルタ・DAC**: どの資料でも詳しい比較は見つからなかった (§9)。

### 5.3 「元のドライバを動かす」と「再実装」の違い

- 【事】**元のコードを動かす**: Open MUCOM88 (Z80 のドライバを Z80 エミュレータで)・QuuBee (PMD.COM 相当を 386 エミュレータで)。曲データへの解釈は元そのもの。
- 【事】**再実装**: 98fmplayer (PMD・FMP)・pmdmini-rs (PMD)・foo_input_pmd/PMDWin (PMD)・mdxmini (MXDRV)・MDPlayer 系 (C# 移植)。PMDWin の「バグ」(98fmplayer の README が `takamichih/pmdwinbuild` の修正版を勧める) のように、再実装ごとに細部が違う。
- 【事】98fmplayer-webasm のテストは `PCM 55,467Hz・S16` の WAV を**参照の WAV とバイト単位で比較**する (テスト用の CC0 の PMD・自作の FMP)。ただし**元のドライバや実機との比較ではない**。

## 6. 楽器 (音色) の表示

### 6.1 形式のデータから直接読める

- 【事】**PMD**: ファイルの先頭の 1 バイトがチップ種 (`0` = OPNA、`1` = OPM) で、その後ろにパートの先頭アドレスが並ぶ。`data[0x18..]` の 2 バイトが音色表の位置 (`data[0] == 0x18` なら音色は**ファイルに入っていない** = 外部の音色)。
  音色表は **26 バイトずつ (音色番号 1 バイト + OPN のレジスタ並びの 25 バイト)**: DT/ML・TL・KS/AR・AM/DR・SR・SL/RR が各 4 オペ分、最後に FB/ALG (`98fmplayer/fmdriver/fmdriver_pmd.c` の `pmd_data_init`・`pmd_get_toneptr`・`pmd_part_tone_fm` から読み取った。**ドライバ自身の仕様書ではない**) [S6]。
  98fmplayer の同じ関数に「`TODO: external tone`」とあり、**外部音色には未対応**。
- 【事】**FMP**: FM 音色は **25 バイトずつ** (`fmtoneptr + tone*25`)、SSG 音色は **6 バイトずつ** (`ssgtoneptr + tone*6`)、ADPCM は 6 バイトずつ (`fmdriver_fmp.c`) [S6]。
- 【事】**MDX**: mdxtract が MDX の音色を DX7 の sysex に変換する (`mdx2syx.py`、MIT) [S24]。MXDRV の音色は YM2151 のレジスタ形式 (README の「OPM の音色を DX7 互換に変換」から)。
- 【事】**MUCOM88**: MML の中に `@n:{ ... }` の形で音色を書く。`voice.dat` (音色集) もある [S24][S13]。FM-SoundConvertor が MUCOM88・FMP (`.mwi`)・PMD (`.mml`)・VOPM (`.fxb`) の音色を相互変換する (MIT) [S24]。
- 【事】`.tfi`・`.dmp`・`.opm` (VOPM のテキスト)・`.fxb`: 音色の**ファイルそのもの**。vgm2x・MDPlayer・Furnace が読み書きする [S12][S20][S24]。
  Okazaki 氏の **`ym-voice`** (ISC、npm) は OPM・OPN・OPN2・OPNA・OPL・OPL2・OPLL の FM 音色のバイナリを**デコード/エンコードする** JS ライブラリ [S19]。

### 6.2 ドライバの状態 (再生中の音色番号・キーオン・音量)

- 【事】**98fmplayer の `struct fmdriver_work` / `fmdriver_track_status`**: トラックごとに `playing`・`key`・`actual_key` (ピッチベンド・LFO 後)・`tonenum`・`volume`・`gate`・`detune`・`fmslotmask[4]`・`ssg_tone`/`ssg_noise` と、`loop_cnt`・`timerb_cnt`・`get_comment()` (CP932 の曲名・作曲者・編曲者・メモ)・`pcmtype`/`pcmname` (PCM バンクの名前) を出す。FM 3ex・PPZ8 8ch・PDZF も [S6]。
- 【事】**音色のパラメータ**は、ドライバでなく**エミュレートしている OPNA のレジスタ**から取る: `tonedata_from_opna()` が 6ch × 4 スロットの AR/DR/SR/RR/SL/TL/KS/ML/DT/AMS と FB/ALG を読み (AMS はハード LFO 未実装のため常に 0)、`tonedata_ch_string()` が **PMD・FMP・VOPM の MML の 1 行** に整形する。GTK の「tone viewer」の元 [S6]。
  → **曲のどの形式でも、チップのレジスタ状態から音色を再構成できる** (レジスタ列を作る VGM・S98 もこの方法が使える【推】)。
- 【事】**pmdmini**: `pmd_get_tracks` (トラック数)・`pmd_get_current_notes` (チャンネルごとの音程)。音色の情報の API は無い [S9]。**mdxmini**: `mdx_get_tracks`・`mdx_get_current_notes` [S11]。
- 【事】**libvgm** (Chip Player JS 経由): `_lvgm_get_voice_count`・`_lvgm_get_voice_chip_name` (声数とチップ名)。音色パラメータは Chip Player JS の画面に出ない (ミュートの切り替えまで) [S17]。
- 【事】VGM からの音色の取り出しの既存ツール: `vgm2x` の `vgm2opm` (OPN 系・OPM・一部 OPL の 4op 音色を `.opm` に。重複音色をまとめる。**実装済みなのは vgm→opm だけ**)・Shiru の vgm2opm・vgm2pre [S24]。MDPlayer は OPN/OPM/OPL の音色パラメータを**クリップボードにテキストで** (FMP7・MDX・MUCOM88・NRTDRV・HuSIC・MML2VGM・`.TFI`・MGSC) 書き出し、256 音色のパレットを持つ [S12]。
- 【未確認】`vgmplay -i`・OPNplug の音色表示は今回確かめていない。

### 6.3 FMDSP 型の表示の再現

- 【事】98fmplayer-webasm の Canvas は fmdsp (upstream の古典的なソフトウェア描画) をそのまま出す: 曲の情報・鍵盤・トラックの状態・レベル・パン・スペクトラム・PMD/FMP のコメントの 5 つのレイアウト・10 の配色。FM1-6・SSG1-3・リズム・ADPCM・PPZ1-8 のミュート・ソロ・全解除・反転。キー操作 (`[` `]` `,` `.` `1`-`0` `-` `Q`-`I` `\` `=`) は Canvas に**フォーカスがあるとき**だけ [S7]。
  音色の**番号**は出る (`tonenum`)。音色の**パラメータ**の表は GTK 版の tone viewer にあり、WASM 版の README には書かれていない (README の範囲) [S6][S7]。

## 7. 組み込みの制約 (RAG-System の実物)

実物の場所はすべて `apps/frontend-web/` (または指定) の下。

### 7.1 ビューアの配線

- 【事】ビューアは `src/components/FileExplorer/Viewers/Registry.tsx` の `defineViewer({ id, extensions, test, component, sniff? })` の行。上から順に test され、順序が優先度。
  `fromKinds('trackerAudio')` のように**拡張子の表 (`FILE_KIND_EXTENSIONS`)** から引く。`extensions` の宣言が `test` より狭いと `viewerExtensionCoverage()` のテストが落ちる。
  拡張子の重なりは `Viewers/__tests__/registry.test.ts` の重複スナップショットが検出する。
- 【事】**拡張子の表は `@sskrc/ui-kit` (別リポジトリ `sskrc/ui-kit`、Release の tarball `vendor/ui-kit/sskrc-ui-kit-0.3.0.tgz`、`ui-kit-assets.manifest.json`) の `src/utils/fileExtensions.ts` にある**。
  新しい種類 (kind) を足すには ui-kit 側の変更とリリースが要る。`apps/ui-kit/` は作業ツリーにあるが `git ls-files` には出ない。
- 【事】head を読んで決める仕組み (`sniff`) がある (`.mdl` の Vensim・`.gb` の Game Boy ROM・`.abc` など)。PMD は先頭 1 バイトが 0/1・`data[0..]` が妥当な 2 バイトのアドレスの並び、という性質があるが、署名 (マジック) は**無い** (【推】誤判定が起きうる)。
- 【事】既存の音の再生 3 系統: `Viewers/Audio/MidiDAWPlayer.tsx` (WebAudioFont・Tone.js、時計は `PlaybackAnchor` 1 本・`Tone.now()` 禁止)・
  `Viewers/Audio/TrackerPlayer.tsx` (libopenmpt を **AudioWorklet** で。`public/libs/chiptune3/` に `chiptune3.js`・`chiptune3.worklet.js`・`libopenmpt.worklet.js` (1.5MB、WASM 同梱) の 3 ファイルが git に入っている)・
  `Viewers/Audio/AudioAnalysisPlayer.tsx`。TrackerPlayer は `import(new URL('/libs/chiptune3/chiptune3.js', origin))` を `@vite-ignore` で読む (Vite の dev が `/` で始まる URL に `?import` を付けて public/ のファイルを拒むため)。
- 【事】ファイルの取得は `Viewers/Common/fileUrls.ts` の `buildContentUrl(fileUuid, shareToken)` (生 URL 禁止の規約)。
  **同じフォルダの付属ファイル** (PCM バンク・`.pdx`) は、`Viewers/Common/siblings.ts` の `createAssetResolver({ baseUuid, shareToken })` と `buildRelativeAssetUrl` が
  `GET /api/v1/internal/files/:uuid/relative?path=...` (`apps/backend-rs/src/api/mod.rs` 297 行 `/relative` → `files::get_file_relative_content`) に渡す。
  `docs/AI/plan/done/viewer-relative-asset-resolution-2026-09-21.md` の規約: 段ごとに `check_visible`・`..` は許す・共有リンクは共有の根の外に出ない・**共有が単体ファイルだと隣のファイルは取れない**。
  → PMD の `.ppc`・FMP の `.pvi`・MXDRV の `.pdx` は、曲が名前を持つ (ヘッダ) ので**この API で引ける形**。大文字小文字: PMD・MXDRV の実ファイルは大文字で、`relative` の名前の一致が大文字小文字を区別するかは**未確認**。
  98fmplayer-webasm の資産の登録 (`asset-registry`) は「ファイル選択/ZIP の名前空間」を前提にしている (README): そのままでは RAG-System の `relative` API を使わない。
- 【事】ダイアログ・メニューは `useModalLayer`・`ShortcutModalScope` が鍵盤を持つ (`docs` 側の規約)。ビューア内のキー操作を持つなら `src/shortcuts/` のディスパッチャ経由 (外の `keydown` は ESLint で禁止)。
  98fmplayer-webasm の Canvas のキー (`[ ] , . 1-0 - Q-I \ =`) はこの規約と別系統で、**組み込むなら調停が要る** (【推】)。
- 【事】i18n: `src/locales/{en,ja}/translation.json` の `preview.tracker.*` に先例 (`needsSecureContext`・`decodeError`・`moduleFile`・`position`)。
- 【事】色: `src/__tests__/style/viewerColors.test.ts` が「描画データの色は `<dir>/palette.ts` に集める」ことを検査する (記憶の記述。ファイルは存在を確認)。fmdsp の 10 の配色は Canvas のインデックスカラーで、DOM のテーマ (light/dark) とは別。
- 【事】アイコン・種別の表示: `Components/fileIconRules.ts` が `kinds: ['audio', 'trackerAudio']` に `FileAudio` を割り当てる。新しい kind を足すとここも要る。

### 7.2 WASM・CSP・secure context

- 【事】本番の CSP (`deploy/content-security-policies.env`): `SPA_CONTENT_SECURITY_POLICY="script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'"`。
  → 同じオリジンの WASM・Worker・AudioWorklet のモジュールは通る (【推】AudioWorklet のモジュールは script-src で見られる。Chrome での実測はしていない)。`eval` が要るものは worker + その worker だけの CSP (STEP・WebVensim の先例)。Emscripten の出力が `new Function` を使うビルドは通らない。
- 【事】別のページに隔離する先例: `public/swf-frame.html` (`sandbox allow-scripts`、Ruffle)・`public/libs/webvensim/embed.html` (`WEBVENSIM_CONTENT_SECURITY_POLICY`、postMessage で本文を渡す。VensimPreview が iframe)・`public/netron/`・`public/libs/scratch/gui` (GitHub Release から `web-assets.manifest.json` で配る大きな資産)・`public/preview-frame.html`。
  Caddy の規則は `setup/container/80-caddy.sh`、試験は `src/__tests__/caddyFrontendPolicy.test.ts`。
- 【事】**AudioWorklet は secure context 限定** (MDN: 「This feature is available only in secure contexts (HTTPS)」) [S25]。
  dev (`http://100.89.33.65:28080`) は平文 HTTP で `isSecureContext=false` (記憶 `insecure-context-web-apis.md`・TrackerPlayer がそのために `preview.tracker.needsSecureContext` のメッセージを出して**再生しない**)。
  98fmplayer-webasm も AudioWorklet 必須で、README は「localhost は secure context として扱われる」と書く [S7]。
  **ScriptProcessorNode** は非推奨だが、MDN のページに secure context の制限の記載は無い (一次の確認は取れていない) [S25]。webMDX はこれを使う [S27]。
- 【事】**SharedArrayBuffer** は cross-origin isolation (COOP/COEP) が要る。98fmplayer-webasm は使わない (「通常の GitHub Pages で動く」)。libymfm.wasm は SAB を TODO に挙げ Safari で難あり [S7][S16]。QuuBee は COOP/COEP を付けて配信している [S23]。RAG-System 側の Caddy が COOP/COEP を出しているかは**確かめていない**。
- 【事】大きさ: 98fmplayer-webasm の core は 553,923 バイト。libopenmpt の worklet は 1.5MB (RAG-System に既存)。Chip Player JS の `chip-core.wasm` の大きさは**取得できなかった** (`chiptune.app/chip-core.wasm` は 404)。

### 7.3 データの扱い

- 【事】ファイルの大きさ: PMD は数十 KB (一般論・ファイルの実測はしていない)・VGM は数 MB になりうる・PCM バンクは別ファイル。ビューアは `apiFetch` で全部読む (TrackerPlayer と同じ)。大きなファイルの制限 (`parseLimits.ts`) は `Viewers/Common/parseLimits.ts` にある。
- 【事】文字コード: PMD のコメントは CP932 (Shift_JIS) (98fmplayer の `get_comment` の注・pmdmini の README)。libvgm は S98 の文字列を ShiftJIS → UTF-8 に変換する (`_cpcSJIS`)。mdxmini の曲名は Shift_JIS で、Chip Player JS は `TextDecoder("shift-jis")` で読む [S6][S9][S15][S17]。
  RAG-System の既存のテキスト処理は「UTF-8 でないテキスト (Shift_JIS / EUC-JP) は読み取り専用」(`docs/frontend-preview.md`)。
- 【事】バックエンドの `FORMATS` に行が無い (§2)。メタデータ抽出 (`common/metadata_extractor.rs`)・サムネイル (`Thumb::CoverArt` はカバーアートがある音声だけ)・変換 (`convert()`)・RAG の対象 (`av_kind`)・全文検索のいずれも、これらの拡張子は**今は通らない**。
  【事】Rust の既存 crate に PMD・FMP・S98・MDX・MUB のパーサは**無い** (§4)。VGM は `soundlog` (MIT)。曲名などのタグの取り出しをサーバーでやるなら自前のパーサか外部ヘルパー (`rag_parse` のような子プロセス: 記憶 `parser-helper-and-converter-uids.md`) になる (【推】)。
- 【事】docs/frontend-preview.md: 外のホストに接続するビューアは管理画面の「外部サービス」で止められる (draw.io・PlantUML・地図・MIDI の音色)。外のホストが運営するプレイヤー (celeste.gg・github.io・pages.dev) を使うなら、この枠に入るか、別の扱いを決める必要がある (【推】)。

## 8. 選択肢と、事実にもとづく利点・欠点

以下は**推奨ではない**。事実 (【事】) と見積もり (【推】) を分けて並べる。

### A. 既存の WASM プレイヤー群を組み合わせる (形式ごとに別の WASM)

内訳 (実在するもの): PMD・FMP は **98fmplayer-webasm** (BSD-2・fmdsp 付き)。VGM・S98・DRO・GYM は **libvgm の WASM** (Chip Player JS から切り出す必要がある。単独の npm は今回見つからず)
または libymfm.wasm (VGM・XGM のみ・2024-01 から止まり)。MXDRV は **mdxmini の WASM** (Chip Player JS の中・GPL-2)。MSX は libkss-js (ISC)。NES・HES・SPC などは GME (LGPL)。

- 利点【事】: 98fmplayer-webasm は **PMD/FMP の再生・FMDSP 風の描画・ミュート/ソロ・Worker+AudioWorklet・ZIP** が既にあり、WASM が 554KB と小さい。BSD-2 の再実装なのでコピーレフトの問題が小さい。
  libvgm は FM のチップの数が多く core を選べる。
- 欠点【事】: 98fmplayer-webasm は **2026-07 にできた新しいリポジトリ (★1・約 10 コミット・LICENSE なし)**。上流の 98fmplayer は 2024-07 から更新が無く、ドライバは「実験中・PMDWin や WinFMP より悪い」と作者が書く。
  形式ごとに**バイナリ・ライセンス・API・保守が別**になる (BSD・GPL-2・GPL-3・LGPL・ISC・MIT が混ざる。libvgm と mdxmini を同じ WASM に束ねると全体が GPL になる【推】)。
  PMD の PPS・P86・MZ の PPZ は未対応。MUCOM88 (`.mub`)・NRD・FMP7 は**既製の Web プレイヤーが見つからない**。
- 必要な作業【推】: ui-kit への kind 追加とリリース・ビューア 1〜数個・`relative` API で付属ファイルを渡す配線・Worker/AudioWorklet のベンダリング (`public/libs/`)・CSP の確認・ROM の扱い (§5.1)・i18n・fmdsp の色/キー操作の調停・全体の GPL の影響の検討。
- リスク【事/推】: dev (平文 HTTP) では再生できない (§7.2)。98fmplayer-webasm の作者が止めたら自分で保守する。AGPL (pmdmini-rs) を使うならネットワーク越しの提供で原文の提供義務が生じうる (**法的な判断はしていない**)。

### B. ymfm 等のコアに自前のドライバを載せる

- 事実: ymfm は BSD-3 で YM2608 など主要な Yamaha のチップを持つ・精度は「聞いて区別がつかない」が目標・ROM と再サンプルは自前 [S14]。
  PMD ドライバの参考実装は 98fmplayer (BSD-2)・pmdmini-rs (AGPL・クリーンルーム)・foo_input_pmd (MIT 表記だが PMDWin 派生)。MXDRV の Rust 実装の足がかりに soundlog (MIT)。
- 利点【推】: ライセンスを BSD/MIT に揃えやすい・RAG-System の流儀 (時計は `PlaybackAnchor`・状態の取り出し API を自分で決める) に合わせて作れる・サーバー側 (Rust) でもブラウザ側でも同じコードにできる余地。
- 欠点【推】: **作業量が最大** (PMD・FMP・MXDRV・MUCOM88 のドライバを 1 つずつ。各ドライバは数千行 (98fmplayer の PMD だけで約 6100 行))。ドライバの細部の精度 (PMDWin との差) を自分で詰める。FMP の仕様書は無く逆解析。
  MUCOM88 は Z80 のドライバを走らせる形で、Z80 エミュレータとドライバのバイナリ (CC BY-NC-SA / エインシャント) の扱いが要る。
- リスク: ドライバ単位の「原音との差」の責任を自分で負う。

### C. 既存の Web プレイヤーを iframe で埋め込む

- 事実: 先例がある (WebVensim は `public/libs/webvensim` に束を置き、`embed.html` を iframe で開き postMessage で渡す。Scratch・Netron も同様)。98fmplayer-webasm は静的サイト (`dist/`) で、**ファイルを外から渡す入口 (postMessage 等) は README に無い** (ファイル選択・ドロップ・ZIP)。
  QuuBee (`msonrm/quubee`、MIT + 寛容ライセンスの集合) は PC-98 の実物の PMD ドライバを動かす (PMD の「原音に近い」点では元のコードを走らせる最も近い選択肢【推】)が、PC-98 のエミュレータごとなので大きく、COOP/COEP を付けて配信している。
  外のホストのデモ (github.io・celeste.gg・pages.dev) を直接 iframe にするのは、ファイルを渡す手段が無い・外のオリジンのコードを走らせる (外部サービスの枠 §7.3) 点で別の問題。
- 利点【推】: 作業が少なく、元の作りのまま使える。
- 欠点【推】: 渡す入口を作るには**ベンダリングした版に手を入れる** (WebVensim は自分の fork + Release の形)。RAG-System の `relative` API・共有・テーマ・キー操作との統合は弱くなる。dev の secure context の問題は同じ (iframe の中も AudioWorklet)。

### D. サーバーで音声に変換して普通のプレイヤーで聴く (+ 状態は JSON で)

- 事実: 既存のバックエンドは ffmpeg で音声を変換する (`Kind::Audio` の `convert()`)・この機械の ffmpeg 8.0.1 は `libgme` demuxer を持つ (VGM・NSF・SPC・GBS・HES・AY・SAP・KSS・GYM が対象のはずで、**FM の細部や S98・PMD・MDX は対象外**)【推】。ネイティブの 98fmplayer・pmdmini・mdxmini を子プロセスで呼べば PMD・MDX も WAV にできる (どれも C/C++ のライブラリで CLI の例がある)。
- 利点【推】: `isSecureContext=false` の dev でも**普通の `<audio>` で再生できる** (AudioWorklet が要らない)・ブラウザに WASM を持たない・サーバーで曲名 (CP932 → UTF-8) とメタデータを RAG・全文検索に載せられる。
- 欠点【推】: ミュート/ソロ・リアルタイムの鍵盤・スペクトラム (FMDSP の表示) は**サンプルと同期した状態の列**をサーバーが作って渡す必要がある (98fmplayer-webasm の「PCM と同じ世代の絵」の仕組みを別の形で作る)。変換のキャッシュ・ジョブ・ネイティブのバイナリの配布 (ライセンス・arm64 のビルド) が要る。
- リスク: 「ユーザーが ROM を持ち込む」形がサーバーでは難しい (サーバーの管理者が 1 つ置くことになる)。

### E. 組み合わせ (例: 軽い形式は A/D、PMD・FMP は A の 98fmplayer-webasm、…)

選択肢の混成。事実としては、A〜D は互いに**排他ではない** (ビューアは形式ごとの行で、レジストリの 1 行が 1 つの実装に対応する)。

## 9. 未確認のこと

- FMDSP の配布物 (lzh) の中の文書・Windows 版の FMDSP の有無・FMDSP が出す画面の細部 (Vector のページの範囲まで)。
- FMP7 の曲データの拡張子、`.fmp` という拡張子が実在するか (今回は資料に出ず表に入れていない)。PLAY6 と `.m26`/`.m86` の帰属 (PMD か FMP 系か) は資料が食い違う。
- PMDWin の**原文のライセンス** (二次資料のみ: pmdmini-rs の NOTICE・Elrinth の README)。pmdmini のリポジトリに LICENSE が無い理由。foo_input_pmd の MIT 表記が PMDWin 派生と両立するか。webMDX のライセンス。
- YM2608 のリズム ROM の**権利**についての一次の根拠。libvgm が ROM を埋め込んでいる法的な扱い。
- VGM・S98・NRD・KSS・PMD のヘッダの**仕様書の本文** (vgmrips は bot 避けで取れず、libvgm・soundlog・98fmplayer のコードで確認)。PMD の曲名・メモの置き場所 (ヘッダの位置) は 98fmplayer の `get_comment` までで、バイトの並びは読んでいない。
- ADPCM・SSG の「実機との差」の客観的な比較 (録音との比較) は見つからず。ymfm と 98fmplayer の SSG・FM の聞き比べはしていない (音を出していない)。
- **実際にビルドして音を出す試し**はしていない (`emcc` が無い)。98fmplayer-webasm のビルド・Chrome での AudioWorklet の CSP の実測 (`script-src 'self'` の下で動くか)・`relative` API が大文字小文字を区別するか・RAG-System の Caddy が COOP/COEP を出すか、は未確認。
- Chip Player JS の WASM の大きさ・libvgm 単独の WASM 配布の有無 (npm)。Furnace の Web 版の有無 (CMake に見つからなかっただけ)。MUCOM88 の `.mub` を読むブラウザの実装 (`mucom88-js` の中身)。
- Nuked の YM2203/YM2608 core が存在するか (見つからなかっただけ)。

## 10. 出典

【RAG-System の実物】`apps/frontend-web/src/components/FileExplorer/Viewers/Registry.tsx`・`.../Viewers/Audio/TrackerPlayer.tsx`・`.../Viewers/Audio/MidiDAWPlayer.tsx`・`.../Viewers/Common/{fileUrls,siblings,parseLimits}.ts`・
`.../Preview/{planPreviewBody,previewTypes}.ts`・`apps/frontend-web/public/libs/chiptune3/`・`apps/frontend-web/node_modules/@sskrc/ui-kit/src/utils/{fileExtensions,fileUtils}.ts` (ui-kit 0.3.0)・
`ui-kit-assets.manifest.json`・`web-assets.manifest.json`・`deploy/content-security-policies.env`・`apps/backend-rs/core/src/media_types.rs`・`apps/backend-rs/src/api/mod.rs`・
`docs/frontend-preview.md`・`docs/AI/plan/done/viewer-relative-asset-resolution-2026-09-21.md`・`src/locales/ja/translation.json`。
記憶: `preview-extension-conflicts`・`midi-player-timing-harness`・`spa-csp-preview-frames`・`insecure-context-web-apis`・`frontend-dev-workflow`・`viewer-style-vocabulary`。

【外部】アクセス日はすべて 2026-11-14。GitHub の値は `gh api repos/<owner>/<repo>` の `license`・`pushed_at`・内容 (`contents`)。

- [S1] Vector「FMDSP」 https://www.vector.co.jp/soft/dos/art/se022227.html
- [S2] pedipanol's guide to MML「PMD intro」 https://mml-guide.readthedocs.io/pmd/intro/ (検索結果の要約のみ)
- [S3] knurek's PMD info (modland) https://modland.scenesat.com/incoming/laboratory/docs/knureks%20pmd%20info.txt
- [S4] FM Sound Driver (FMP) の説明 (modland) https://modland.scenesat.com/pub/modules/FM%20sound%20driver%20(FMP)/fmp.txt
- [S5] mml-guide「Handling PCM」 https://mml-guide.readthedocs.io/pmd/pcm/
- [S6] myon98/98fmplayer https://github.com/myon98/98fmplayer (README・README.ja.md・`fmdriver/fmdriver.h`・`fmdriver_pmd.c`・`fmdriver_fmp.c`・`tonedata/`・`libopna/`・`fmdsp/`・LICENSE=BSD-2-Clause)
- [S7] w-dee/98fmplayer-webasm https://github.com/w-dee/98fmplayer-webasm (README・`vendor/98fmplayer/CHANGES.md`・デモ https://w-dee.github.io/98fmplayer-webasm/ の `core/fmplayer-core.wasm` = 553,923 バイト)
- [S8] stuerp/foo_input_pmd https://github.com/stuerp/foo_input_pmd (README・`PMD/`・MIT)
- [S9] mistydemeo/pmdmini https://github.com/mistydemeo/pmdmini (README・`src/pmdwin/pmdwin.cpp`・`src/fmgen/`)
- [S10] vbxq/pmdmini-rs https://github.com/vbxq/pmdmini-rs (README・NOTICE・AGPL-3.0-only)・デモ https://pmdmini.celeste.gg
- [S11] gzaffin/mdxmini https://github.com/gzaffin/mdxmini (README・`mdxmini.txt`・`src/mdxmini.h`・GPL-2.0)
- [S12] kuma4649/MDPlayer https://github.com/kuma4649/MDPlayer/blob/master/README.md (GPL-3.0)・kuma4649/PMDDotNET・mucomDotNET・mml2vgm (いずれも GPL-3.0)
- [S13] onitama/mucom88 https://github.com/onitama/mucom88 (README・LICENSE=CC BY-NC-SA 4.0・fmgen の配布規定の転載)
- [S14] aaronsgiles/ymfm https://github.com/aaronsgiles/ymfm (README・GeneralInfo.md・`src/ymfm_opn.cpp`・`src/ymfm.h`・BSD-3-Clause)
- [S15] ValleyBell/libvgm https://github.com/ValleyBell/libvgm (`player/s98player.cpp`・`emu/cores/*`・`emu/CMakeLists.txt`・`emu/cores/fmopn_2608rom.h`・Compiling.txt)
- [S16] h1romas4/libymfm.wasm https://github.com/h1romas4/libymfm.wasm (BSD-3-Clause)
- [S17] mmontag/chip-player-js https://github.com/mmontag/chip-player-js (README・`scripts/build-chip-core.js`・`src/players/*.js`・GPL-3.0)
- [S18] nukeykt/Nuked-OPN2・Nuked-OPM・Nuked-OPL3 https://github.com/nukeykt/ (README・LGPL-2.1)
- [S19] digital-sound-antiques の emu2149・emu2413・emu8950 (MIT)・libkss・libkss-js・ym-voice・mucom88-js https://github.com/digital-sound-antiques
- [S20] tildearrow/furnace https://github.com/tildearrow/furnace (README・LICENSE・`papers/format.md`・`src/engine/fileOps/`)
- [S21] libgme/game-music-emu https://github.com/libgme/game-music-emu (readme.txt・LGPL-2.1)
- [S22] QuuBee の記事 https://note.com/msonrm/n/ne71974acfcbb (fmgen の条件は S13 の転載と QuuBee の CREDITS.md)
- [S23] msonrm/quubee https://github.com/msonrm/quubee (CREDITS.md)・h1romas4/chipstream https://github.com/h1romas4/chipstream (`soundlog` MIT)
- [S24] optiroc/mdxtract (MIT)・vampirefrog/vgm2x・vampirefrog/fmtoy (GPL-3.0)・DM-88/FM-SoundConvertor (MIT) (いずれも GitHub の README)
- [S25] MDN https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet ・ https://developer.mozilla.org/en-US/docs/Web/API/ScriptProcessorNode
- [S26] crates.io (`cargo search` / `cargo info`、2026-11-14): soundlog・ymfm-sys・gme・game-music-emu・opl-emu・oplon・spc_tag・oxideav-nsf
- [S27] webMDX (wothke) https://www.wothke.ch/webMDX/
- [S29] Elrinth/xmplay_pc98_plugin https://github.com/Elrinth/xmplay_pc98_plugin (README)
(S28 は欠番: 実物のコードは上の「RAG-System の実物」)
