# 互換プレビューの調査: 原本のエンジン・ドライバを同梱できない形式の公開仕様と許諾の事実 (2026-11-15)

FM 音源ビューアの F14 ([fm-music-viewer-2026-11-14.md](../../plan/open/fm-music-viewer-2026-11-14.md) の表の行) のための調査。
利用者の要望 (2026-11-15): 原本のエンジン・ドライバを同梱できない/していない形式を、**音は原本と違ってよい**ので何らかの形でプレビューしたい。
具体的には `.muc` (MUCOM88 の MML) は音も欲しい。DX7 の `.syx` も音を聞きたい (F11 は表示だけの予定)。

この文書は**事実だけ**を書く。どの道を採るか・F14 を何段に分けるかは方針 (`plan/`) の仕事で、ここには書かない。
記号は調査の流儀どおり: **【事】** は自分で見た事実、**【推】** は確かめていない推定、**【報】** は検索の要約だけで原文を自分では読んでいないもの。
権利の「解釈」(これは使える・使えない) は書かない。書くのは**ライセンスの原文が何と言っているか**と、**原文を読めたかどうか**。
原本のドライバのコードを写す・見ながら書く調査はしていない。読んだのは README・仕様書・形式の文書・ライセンスの表記・ファイルの一覧と行数だけ。
調べた日に取った上流は、調査用の浅い clone (作業場所はスクラッチ。コミットしていない) で行数と著作権の表記を数えた。

前提 (この写しの HEAD `a577bafb`): 実装済みのエンジンは PMD (F2)・FMP (F3)・KSS (F7、`.kss` だけ)。**F5 (libvgm)・F6 (MDX)・F8 (GME) の記録は、この写しに無い** (`fm-music-viewer-f5/f6-*.md` と `libvgm-license-2026-11-15.md` は見つからなかった)。そのため libvgm の形式のうち足りないものは本調査の対象にできていない (§9)。
方針 §10.1 の 7: 「MUCOM88 は対象にしない (Open MUCOM88 は CC BY-NC-SA 4.0 で GPL 系の許しの外)」。本調査はその決めの後に出た要望のもの。

## 0. 要点の表 (事実の要約)

| 形式 | 公開された仕様 | 許諾の明確な実装 | 備考 |
| --- | --- | --- | --- |
| DX7 `.syx` (6 オペレータ) | あり (バルク 4104 バイト・単音 163 バイトのレイアウトとチェックサムは §1)。出どころは 1993 年のメーリングリストの投稿と Yamaha のマニュアル | **あり**: msfa (Google の DX7 エンジン) は **Apache-2.0**。Dexed (GPL-3) も取り込んでいて msfa の部分は Apache-2.0 のまま | ymfm に 6 オペレータのコアは**無い** (README が「実装なし」と書く) |
| DX21/DX100/TX81Z/DX11 の 4 オペレータの `.syx` | TX81Z のマニュアルに VMEM (format 4・4104 バイト) の記述 (§2) | ymfm の OPM (YM2164 含む)・OPZ (YM2414) は **BSD-3** で実装あり | DX7 と同じ 4104 バイトだが format 番号が違う (4 と 9) |
| `.muc` (MUCOM88 の MML) | あり (Open MUCOM88 の wiki の MML リファレンス・パッケージの readme・mucomDotNET の MML.txt。**権利の明記は無いか CC BY-NC-SA 系**。§3) | **許諾が明確なものは見つからなかった**。原本 (Open MUCOM88) は CC BY-NC-SA 4.0。mucomDotNET は README が GPL-3 と書くが、同じ README が CC BY-NC-SA のコードを改変して使ったと書く | 互換のコンパイラ・ドライバを自前で書く道の素材は公開仕様 (MML リファレンス) と ymfm の YM2608 |
| `.mub` (MUCOM88 のコンパイル済み) | 非公式の Kaitai 記述 (ライセンス表記なし)・mucomDotNET の拡張形式の文書 (GPL-3 の repo)・Open MUCOM88 のソース | 同上 | 1 曲 1 ファイル。ヘッダは `MUC8` |
| `.mgs` (MGSDRV) | **あり**: `mgs-format.md` (ISC の repo。MGSC が出力したバイナリの解析で作ったもの)・MGSC の MML の文書 | **MGSDRV 自身の配布条件が明記されている** (§5): 無償・改造しない・著作権表示つきで組み込める。**新しいドライバを公開仕様に沿って書くのは問題ないと明記** | MGSDRV のソースは非公開で、配布される予定もない |
| `.mpk` `.mbm` `.opx` `.bgm` (MuSICA/KINROU5) | **見つからなかった** (§5) | 見つからなかった。kss-drivers の README は「著作権のある資料」とだけ書く | libkss は原本のドライバの Z80 コードを走らせる |
| FMP7 | **見つからなかった** (旧 FMP と「まったく別の形式」と書いた文書はある。§6) | 見つからなかった | |
| MNDRV (`.mnd`)・NRTDRV (`.nrd`) | **見つからなかった** | 見つからなかった | MDPlayer (GPL-3) が再生する |

## 1. DX7 の SysEx (6 オペレータ)

### 1.1 バルク (32 ボイス) と単音の形 【事】

出どころ: Dexed の `doc/sysex-format.txt`。中身は **1993-09-25 の Ewan A. Macpherson (Waisman Center) のメーリングリストの投稿の写し**で、ファイルの先頭に投稿のヘッダがそのまま残る。投稿は「DX7 MIDI Data Format Sheet・Steve DeFuria の記事 (Keyboard 誌 1987-01)・DX7 が吐くものを見たこと」から作ったと書く。ライセンスの表記は無い。
https://github.com/asb2m10/dexed/blob/master/doc/sysex-format.txt (clone で全文を読み、WebFetch の要約と突き合わせた)。

| 種類 | 並び | 全体の長さ |
| --- | --- | --- |
| 単音 | `F0 43 0n 00 01 1B` + 155 バイト + チェックサム + `F7` | 163 |
| 32 ボイスのバルク | `F0 43 0n 09 20 00` + 4096 バイト (128 × 32) + チェックサム + `F7` | 4104 |

- `43` は Yamaha の ID。**`0n` の上位 4 ビットがサブステータス (0)、下位 4 ビットが MIDI チャンネル**。つまり先頭の 4 バイトは `F0 43 0n 09` で、`n` はチャンネル番号 (文書は「00 = sub-status 0 and channel 1 (low nibble = channel)」と書く)。方針 §4 の `.syx` の `sniff` の案は先頭 `F0 43 00 09` と書いているが、この文書に従えばチャンネル 1 の場合だけを指す。
- 長さの 2 バイトは 7 ビットずつの大エンディアン (`20 00` = 32 × 128 = 4096、`01 1B` = 155)。
- チェックサム = データのバイトの総和の 2 の補数の下位 7 ビット (`(-sum) & 0x7F`)。**総和はデータの 155 バイト (または 4096 バイト) だけ**で、ヘッダは含まない。

単音 (155 バイト・展開形): オペレータは **OP6 から OP1 の順**に 21 バイトずつ (基点 0・21・42・63・84・105)。1 オペレータの中:
EG のレート 1〜4 (0〜99)・EG のレベル 1〜4 (0〜99)・キーボードレベルスケーリングの折れ点 (0〜99、C3 = 27)・左の深さ・右の深さ (0〜99)・左の曲線・右の曲線 (0〜3)・レートスケーリング (0〜7)・振幅変調感度 (0〜3)・キーベロシティ感度 (0〜7)・出力レベル (0〜99)・発振モード (0 = 比率・1 = 固定)・周波数の粗 (0〜31)・周波数の細 (0〜99)・デチューン (0〜14、7 が 0)。
全体のパラメータ (126〜154): ピッチ EG のレート 4・レベル 4 (126〜133)・アルゴリズム (134、0〜31)・フィードバック (135、0〜7)・発振器の同期 (136)・LFO の速さ・遅れ・ピッチ変調の深さ・振幅変調の深さ (137〜140)・LFO の同期 (141)・LFO の波形 (142、0〜5: 三角・のこぎり下・のこぎり上・矩形・サイン・S&H)・ピッチ変調感度 (143、0〜7)・トランスポーズ (144、0〜48)・ボイス名 10 文字 (145〜154)。パラメータ 155 (オペレータのオン・オフ) は編集専用でダンプに入らない。

バルクの 1 ボイス (128 バイト・詰め形): オペレータは OP6 から 17 バイトずつ (0・17・…・85)。バイト 11 = 右曲線 (ビット 3〜2) と左曲線 (1〜0)。12 = デチューン (6〜3) とレートスケーリング (2〜0)。13 = キーベロシティ感度 (4〜2) と振幅変調感度 (1〜0)。14 = 出力レベル。15 = 周波数の粗 (5〜1) と発振モード (0)。16 = 周波数の細。全体: 102〜109 ピッチ EG・110 = アルゴリズム (4〜0)・111 = 同期 (3) とフィードバック (2〜0)・112〜115 = LFO の 4 つ・116 = ピッチ変調感度 (6〜4)・波形 (3〜1)・LFO の同期 (0)・117 = トランスポーズ・118〜127 = 名前。
この詰め形のビットの並びは、**msfa の `patch.cc` の `UnpackPatch` (128 → 156 バイトの展開) と同じ並び**であることを確かめた (§1.2)。

### 1.2 Yamaha の一次の資料: 読めなかった 【事】

- 仕様の元は Yamaha の「DX7 MIDI Data Format」(マニュアルの MIDI の節)。公式の PDF とされる `https://br.yamaha.com/files/download/other_assets/9/333979/DX7E1.pdf` は **403 で読めなかった**。
- Dave Benson のページ (`https://homepages.abdn.ac.uk/d.j.benson/pages/html/dx7.html`) は運用マニュアルとサービスマニュアルの PDF へのリンクと MIDI の実装表 (`dx7-midi.txt`、v1.6) を置く。実装表の SysEx の欄は「Voice parameters」の 1 行だけで、**フォーマットのバイトの記述は無い**。同ページに権利の表記は「© Dave Benson 2010」だけ。
- manualslib の運用マニュアルの 33 ページ目 (受信データの表) は、バルクの受信条件 (チャンネルの一致・システム情報・メモリ保護) とチェックサムの断片だけで、ヘッダ・バイト数・全体の長さは書いていない。
- `https://homepages.abdn.ac.uk/d.j.benson/pages/dx7/E-midispec.txt` は **Grey Matter Response の E! (DX7 の改造品) の MIDI の仕様** (1998-01-13 のメール)。形式の番号は 00h〜04h・単音は 256 バイト・32 ボイスは 8192 バイトと書く。**標準の DX7 の format 9 の記述ではない** (標準の DX7 の 4104 と食い違うので、取り違えない)。
- Dexed の `doc/` に `TX802-SYSEX.pdf` がある (DX7II 系の SysEx の資料)。中身は読んでいない。

### 1.3 許諾の明確な実装: msfa (Apache-2.0) 【事】

- **msfa** = `google/music-synthesizer-for-android`。GitHub 上の表示は「Apache-2.0 license」、ルートのファイルは `COPYING` (Apache License 2.0 の全文: clone で確かめた)。**2023-01-27 にオーナーがアーカイブ** (読み取り専用)。最後のコミット `f67d41d3` (2017-09-12)。説明は「Automatically exported from code.google.com/p/music-synthesizer-for-android」。
- エンジンは `app/src/main/jni/` の C++: `dx7note`・`env`・`fm_core`・`fm_op_kernel`・`freqlut`・`lfo`・`pitchenv`・`sin`・`exp2`・`patch` (展開) の 10 組で **合計 1,819 行** (clone で `wc -l`)。これらのファイルの先頭は **Apache License 2.0 の表記 (Copyright 2012/2013 Google Inc.)**。Apache の表記が無いのはテスト用の `test_neon.cc` だけ。32 ビットの固定小数点・`patch.cc` に **128 バイトの詰め形 → 156 バイトの展開形** (`UnpackPatch`)・`Dx7Note::init(patch, midinote, velocity)` と `compute(buf, lfo_val, lfo_delay, ctrls)`。サンプルレートは `Lfo::init(double)`・`Freqlut::init(double)` で受ける。`dx7note.cc`・`fm_core.cc` が `<iostream>` を、`exp2.cc` が `<stdio.h>` を include する (コメントアウトされた printf のため)。
- **Dexed** (`asb2m10/dexed`): 全体は **GPL-3** で、**README が「msfa は協業のため Apache 2.0 のまま」と書く**。`source/msfa/` は 25 ファイル・2,577 行。`tuning.cc`・`tuning.h` を除く全部のファイルに「Apache License」の文言がある (著作権者は Google Inc. 2012/2013・Pascal Gauthier 2016〜2025・`porta.h`/`porta.cpp` は Jean Pierre Cimalando 2019)。`tuning.h` は外部の `Tunings.h` を include し、**Apache の表記が無い** (`libMTSClient.h` を include するのは `dx7note.h`)。Dexed の `dx7note.cc` は Google の版より新しい (`init` が `channel`・`ctrls`・MTS 対応を持つ)。clone したコミット `fea2f0f0`。
- **webdx7** (`webaudiomodules/webdx7`): msfa を Emscripten で WASM にして AudioWorklet で鳴らす試み。**webdx7 のコードは MIT・msfa は Apache-2.0** と README が書く。「作業中」で、「現在の AudioWorklet の制限を避けるための hack で、ベストプラクティスと考えるな」と README が書く。162 star・27 コミット。
- **精度の事実**: msfa の wiki (`wiki/YamahaDx7.wiki`) は「実物にできるだけ正確に合わせる・場合によっては超える」ことを目標と書き、実物の DX7s を MIDI で鳴らして 192 kHz/24 ビットで録る試験の枠組みで測ったと書く。`Dx7Envelope.wiki` は「ほぼビットまで正確な DX7 の包絡の模型」と書く。DX7 の標準のサンプルレートは 49,096 Hz (`Dx7Hardware.wiki`)。Dexed の README は「DX7 に近い模型 (closely modeled)」とだけ書き、ビット一致は主張しない。KVR・Cantabile のフォーラムの書き込み 【報】は、Dexed の旧モード (Mark I・OPS) に実機とのクリックの違い・出力段の ~14 kHz のフィルタの有無の差があると書く (**逸話で、測定ではない**)。

### 1.4 ymfm に 6 オペレータのコアは無い 【事】

ymfm (`aaronsgiles/ymfm`、コミット `81aec25c`、2026-07-27、BSD-3-Clause) の README: 実装済みは OPM/OPP (YM2151・YM2164)・OPN の系 (YM2203・YM2608・YM2610/B・YM2612・YM3438・YMF276・YMF288)・OPL の系 (OPLL・OPL4 まで)・OPQ (YM3806)・**OPZ (YM2414: TX81Z・DX11・YS200・Korg Z3)**。「視野にあるが実装が無い」の欄に **YM21280 (OPS) / YM21290 (EGS) [DX7・DX1・DX5・DX9・TX7・TX216・TX416・TX816]**。`src/` にも OPS のファイルは無い (`ymfm_opx.h` の先頭のコメントは OPX のレジスタの地図で、OPS ではない)。
Nuked-OPS (OPS の decap ベースの核) は検索で見つからなかった (別の人の「次に来るかも」という推測の書き込みだけ)。Ken Shirriff が YM21280 を decap して逆解析した連載がある (`https://www.righto.com/2021/12/yamaha-dx7-chip-reverse-engineering.html` ほか。更新レート 49.096 kHz・96 のオペレータの回り方・アルゴリズムの実装・出力回路・制御レジスタ)。ブログの著作権は筆者のもので、コードの公開は確かめていない。商用の「ビット一致」の DX7 の実装 (Plogue OPS7・Arturia DX7 V) が存在するが、いずれも商用で非公開。

### 1.5 6 オペレータの音色を OPN/OPM の 4 オペレータで近似する方法 【事】

**公開された変換の手法・論文・実装は見つからなかった**。見つかったのは次の断片だけ。
- DX9 は DX7 と同じチップで、**ファームウェアがオペレータ 1・2 を使わない 4 オペレータ機**。DX9 のアルゴリズム 1〜8 は **DX7 のアルゴリズム 1・14・8・7・5・22・31・32** に固定 (bryc の gist `Collecting info on Yamaha FM soundchips` / `!Algorithms.md`、gist にライセンスの表記なし)。YM2151 の 8 つのアルゴリズムは DX9 の 8 つに由来し、3 番目だけ配置が少し違う (Wikipedia の YM2151 の項)。
- 2002 年の Y12Manager (KanedaFr) が DX7・TX81Z の `.syx` を YM2612 の `.y12` に変換する (SpritesMind のフォーラム 2012-11。ダウンロード先 `http://gendev.spritesmind.net/files/Y12Manager.zip`。ソースの有無・ライセンスは不明・読んでいない)。同じスレッドの発言: 余った 2 オペレータは TL=127 で消す・「近似するしかない」「近似してはいけない」の両論・4 オペレータの DX11 (YM2414) の音色の方が変換元として良い。
- DXconvert (Python 製) は OPM の音色 → SysEx の変換 (DefleMask のフォーラム。4 オペレータの SysEx。ソース・ライセンスは読んでいない)。VOMP は FL Studio のプラグイン。
- **パラメータの意味の違い** (事実として仕様から): DX7 の EG は 4 つのレートと 4 つのレベル (0〜99) で、減衰は指数・アタックは線形に近い形 (msfa の `Dx7Envelope.wiki`)。OPM/OPN の EG のレジスタは AR・D1R・D2R・RR・D1L・TL・KS を持つ (ymfm の `ymfm_opn.h`・`ymfm_opm.h` のレジスタの地図)。DX7 の周波数は「粗 0〜31 + 細 0〜99」または固定周波数 (§1.1)、OPN/OPM の Multiple は 4 ビットの 0〜15 (`ymfm_opn.h` 88 行・`ymfm_opm.h` 89 行)・OPM はさらに DT2 の 2 ビット (`ymfm_opm.h` 214 行)。ymfm の OPN/OPM のレジスタの地図には、DX7 のキーボードレベルスケーリング・ピッチ EG・LFO の波形選択・遅れ付きの LFO に当たるレジスタが見当たらない (OPM のハード LFO の波形選択は別にある可能性があり、全部を突き合わせてはいない)。
- DX21/DX100 (OPP)・TX81Z/DX11 (OPZ) の 4 オペレータの音色は OPM・OPZ のレジスタに近い形で、ymfm に OPM と OPZ のコアがある (§2)。

## 2. 4 オペレータの SysEx (DX21・DX100・TX81Z・DX11) 【事】

- TX81Z のマニュアルの「System Exclusive Data Format」(manualslib、ページ 69): **VMEM (32 ボイス) = `F0 43 0n 04 10 00` + VMEM のデータ + チェックサム + `F7`・「data size = 128 × 32 = 4096 (1000h)」・全体 4096 + 8 = 4104**。「ACED と VCED の両方のパラメータを 32 ボイス分含む」。マニュアルの表記は `10 00` で、DX7 の `20 00` と違う (この食い違いの理由は確かめていない)。**DX7 のバルクと同じ全体の長さ 4104 で、format の番号 (04 と 09) だけが違う**。
- DX100・DX21・DX27・DX27S・DX11・V2・TX81Z・YS100・YS200・DS55・TQ5 は互いに SysEx を渡せる (複雑な形式を共有する) と書く記事がある 【報】(DX21 や DX100 の VMEM の個別のレイアウトを確かめた資料は見つからなかった)。
- 4 オペレータ機の音色は 8 つのアルゴリズム (§1.5) で、TX81Z/DX11 は OPZ (波形 8 種・固定周波数・シフト)。ymfm の OPZ は 810 行・BSD-3。

## 3. `.muc` (MUCOM88 の MML)

### 3.1 権利の事実 【事】

| 対象 | 原文が言うこと | 出どころ |
| --- | --- | --- |
| Open MUCOM88 (Windows 版とソース) | README: 「MUCOM88 Windows 及びソースコードは、クリエイティブコモンズで規定された **CC BY-NC-SA 4.0** ライセンスで公開されています」。非営利なら紹介・複製・再配布は自由 (ドキュメントとライセンス表記 `license.txt` を付ける)。有償・商用の配布は作者へ問い合わせ。ユーザーが作った曲と MML の権利はユーザーのもの | `https://github.com/onitama/mucom88` |
| PC-8801 版のソース (`pc8801src/`: original・common・ver1.0・ver1.1・ver1.2) | README: 「OPEN MUCOM 88 and its source code are released under a CC BY-NC-SA 4.0 license」。wiki の「PC 8801 版ソースコードについて」(2020-04-02) は著作権表示 `MUCOM88 Copyright 1987-2020 (C) Yuzo Koshiro / Open MUCOM88 maintained by ONION software/onitama` だけで、**条件の記述は無い** | `…/pc8801src`・wiki |
| 原本 (Ancient の OPEN MUCOM PROJECT) | 2018-12-26 にライセンスを **CC BY-NC-SA 4.0** に変更。ALPHA-DOS は別に **CC BY-NC-ND 4.0**。ディスクイメージ (.d88) と SDK を無償で配布 | `https://www.ancient.co.jp/~mucom88/` |
| サンプル曲 (sampl1〜3.muc) と `mucompcm.bin`・`voice.dat` | Yuzo Koshiro 提供。「曲名 / Copyright(C) by Yuzo Koshiro」の表記を求める | readme.txt |
| fmgen | 帰属の表示・フリーで配る・改変の明記・原文のまま。**商用ソフト (シェアウェア含む) への組み込みは作者の事前の合意が要る** | readme.txt |
| MML リファレンス (wiki の `MMLReference`) | **この wiki ページに権利の記述は無い** (repo 全体の README が上の CC BY-NC-SA を述べる。wiki が同じかは書いていない) | wiki |
| `package/` | `readme.txt`・`history.txt`・`license.txt`・`FmToneEditoe.txt`・サンプル 3 曲・`voice.dat`・`mucompcm.bin`・実行ファイル | `…/tree/master/package` |

`license.txt` と ライセンス全文のページ自体は読めなかった (README・readme.txt が内容を述べる)。

### 3.2 MML の文法の公開された文書 【事】

- **Open MUCOM88 wiki `MMLReference`** (英語・日本語の 2 ページ。`https://github.com/onitama/mucom88/wiki/MMLReference`)。ページ末尾に「すべてのパラメータの完全な構文は書いていないのでソースを見よ」とある。内容:
  - **パート**: OPN (YM2203) は A〜F・OPNA (YM2608) は A〜K。**A〜C = FM 1〜3・D〜F = SSG 1〜3・G = リズム・H〜J = FM 4〜6・K = ADPCM**。
  - **音符**: `c d e f g a b` + `+`/`-` + 長さ・`.` 付点・`r` 休符・`^` タイ・`&` スラー・`{…}` ポルタメント。**オクターブ** `o1〜o8` (既定 o6)・`>` `<` (ADPCM は逆)。**長さ** `l`・`%` (クロック数)・`C` (全音符のクロック数、既定 128)。**テンポ** `t` (FM の Timer B の値)・`T` (四分音符/分)。**音量** `v` (FM/SSG 0〜15・ADPCM 0〜255)・`)` `(` 相対・`V`・パン `p`・`q` (スタッカート)・`D` デチューン (−32768〜32767)・`K` 移調 (−128〜128)・`k`・`s` (v1.7 のシャッフル)・`L` ループ点・`J` 開始位置・`[ … ]n` ループ (`/` で最後に抜ける)・`\=n1,n2` エコー・`R`・`RF`・`Rm` リバーブ・`*n` マクロ呼び出し (定義は `#*n{…}`・入れ子可)・`:` ここでコンパイルを止める・`!` パートの残りを無音・`;` コメント・`|` 無視。
  - **音色**: `@n` (FM の音色・SSG のプリセット 0〜15・ADPCM の番号・リズムは 6 ビットのマスク)・`@"名前"`。**FM の音色の定義は 2 通り**: (1) テキスト: `@n:{` の次に `FB,AL` の行、続く 4 行が各オペレータの 9 個 (AR DR SR RR SL TL KS ML DT) (2) 音色エディタのレジスタの並びで `@%nnn` と 25 バイト (OP1/OP3/OP2/OP4 の順)。
  - **FM**: `H` (ハード LFO: 速さ 0〜7・PMS 0〜7・AMS 0〜3)・`M n1,n2,n3,n4` (ソフト LFO: 遅れ・クロック単位・振幅・量。`MF` `MW` `MC` `ML` `MD`)・`S` (効果音モードのスロットデチューン)・`y` (レジスタ直書き)・`yDM` `yTL` `yKA` `yDR` `ySR` `ySL` `ySE`。
  - **SSG**: `E AL,AR,DR,SL,SR,RR` (ソフトウェア包絡)・`P` (ミキサー 0〜3)・`w` (ノイズ周波数 0〜31)・プリセット @0〜@15 の値の一覧 (ページに載る)。**リズム**: BD 1・SD 2・CYM 4・HH 8・TOM 16・RIM 32 のビットの和・`vn1,…,n7`。**ADPCM**: @1〜@16 の名前の一覧 (kick・snare・…・chorus)・`vm`。
  - 「未実装」とページが書くもの: `MT` (TL へのソフト LFO)・SSG の音色登録 `@n1=…`。
- **タグ** (wiki の「MUCOM88 Windows について」と readme.txt): `#title`・`#composer`・`#author`・`#comment`・`#date`・`#voice` (音色ファイル名)・`#pcm` (ADPCM ファイル名)・`#driver` (`mucom88` = 1.7・`mucom88E` = 1.5・`mucom88EM` = 拡張メモリ・`mucomDotNET`)・`#invert on` (`<` `>` `(` `)` の意味を逆に)。列挙に無いタグは誤りでなく情報として保存される。ページの書き方は「# タグ 設定」で、**実ファイルでは `#driver mucomDotNET` の形** (mucomDotNET の `Samples/Po.muc` の先頭行で確かめた。音色定義は `@100:{ … }` で、続く行が FB AL と 4 × 9 個の数。パートの行は `A C192 t199l4@100v15q3` のように**先頭にパート名とスペース**。文字コードは Shift_JIS 系の日本語コメント)。
- **`mucomDotNET` の `MML.txt`** (28,918 バイト・GPL-3 の repo): Open MUCOM88 との**差分だけ**を書く (追加のコマンド・タグ: `#CarrierCorrection` `#PCMInvert` `#OPMClockMode` `#OPMPanReverse` `#SSGExtend` など)。独自機能を使った曲は mucomDotNET 以外で鳴らせないと明記。
- 原本のマニュアル (MUSIC LALF/MUCOM88 のディスクにある MML コマンドリファレンス) は、ディスクイメージに入っているとだけ分かり、**読めなかった**。

### 3.3 `.mub` の形 【事】

- wiki: 「MUC 形式をバイナリにしたもの。演奏データ・FM 音色・ADPCM データを含む」(内部の並びは書かない)。1 曲 1 ファイル。
- 非公式の Kaitai Struct の記述 (murachue の gist `describe openmucom88 binary format in kaitai struct`、最終更新 2019-08-10、**ライセンス表記なし**・作業中で TODO あり): 先頭に ASCII の **`MUC8`**・続く 7 つのリトルエンディアン u4 (データ・タグ・PCM の位置と大きさ・ジャンプ数)・データ部 (曲番号・音色表と SSG への位置・タイマー値・トラックのポインタ: FM 3・SSG 3・ドラム 1・FM 4)・各項目の先頭バイト (0x80 未満 = 音符・0x80〜0xEF = 休符・0xF0〜0xFF = コマンド)・音色 (4 オペレータ)・**タグ = ヌル終端の UTF-8 の文字列**・PCM 32 エントリ (16 バイトの名前・不明 12 バイト・オフセット・大きさ)。出どころとして Open MUCOM88 のソース (`cmucom.h`・`music2.asm` の特定のコミット) を指す。
- mucomDotNET の `ExtendFormat.txt` (GPL-3 の repo): `muPb` で始まる**独自の拡張形式** (mucomDotNET 専用)。構成のうち「ページデータ」「音色データ」「PCM データ」「曲情報」は **mucom88 の同名部分のバイナリと互換**と書く。

### 3.4 `.muc` を鳴らす経路に使える既存のもの 【事】

| もの | 許諾の原文 | 内容 |
| --- | --- | --- |
| Open MUCOM88 | CC BY-NC-SA 4.0 (§3.1) | **MML のコンパイラ (`muc88`) は元の Z80 のプログラム**で、Windows 版は Z80 のエミュレーターで走らせる (wiki: 「Windows 版は元の Z80 コードをエミュレートし、FM は fmgen」・BIOS・ROM・ディスクイメージは要らない)。C++ の部分は `cmucom.cpp`・`mucomvm.cpp` (Z80 の VM)・`adpcm.cpp` ほか |
| MucomWeb.Play (aosoft) | ページに **CC BY-NC-SA 4.0** と明記 | ブラウザ内で MML をコンパイルして鳴らす。`mucom88.js` と `.js.mem` (Emscripten 由来と推測)。リポジトリに LICENSE の表示なし。サンプルは `sampl2.muc`・`sampl3.muc` (Koshiro の著作権表記) |
| mucomDotNET (kuma4649) | README: 「mucom.NET は **GPLv3** ライセンスとします」。**同じ README の表は「mucom88/mucom88win → CC BY-NC-SA 4.0 → コード改変」「AMD98 → ? → コード改変」と書く**。`LICENSE.txt` は GPL-3 の全文。**mml2vgm の README は同じ mucomDotNET を「CC BY-NC-SA 4.0」と表に書く** | `.muc` をコンパイルし、`.mub` を再生する C# の実装。**コンパイラ** `mucomDotNETCompiler/` は 8,548 行 (`muc88.cs` 5,780・`compiler.cs` 1,309・`expand.cs` 548・`msub.cs` 529…)、**ドライバ** `mucomDotNETDriver/` は 6,893 行 (`music2.cs` 5,944・`driver.cs` 949)。ファイル名は原本の Z80 のモジュール名 (`muc88`・`music2`・`expand`・`msub`) と同じ。README は「mucom88 を .NET 版に**移植**したもの」と書く。チップは MDSound (GPL-3・DLL の動的リンク) |
| mucomMD2vgm (kuma4649) | **GPL-3.0** (README: 「GPLv3 ライセンスに準ずる物」) | MUCOM88 の形式の MML から VGM/XGM を作る (メガドライブ向けの YM2612+SN76489・OPL/OPM も)。MML は mucom88 準拠と書く。Open MUCOM88 への言及は「SpecialThanks の mucom88/mucom88win」だけ |
| MDPlayer (kuma4649) | **GPL-3.0** | `.muc` `.mub` `.mnd` `.nrd` `.mgs` `.bgm` `.m` `.mdx` ほか多数を再生する C# のプレイヤー。FMP/MNDRV/MUCOM88 は参照元として挙げる |
| mml2vgm (kuma4649) | **GPL-3.0**。ただし README の表に **mucomDotNET: CC BY-NC-SA 4.0・M98DotNET: CC BY-NC-SA 4.0・MDSound: LGPL** と書く | `.muc` を含む複数の MML を VGM に変換する |
| ctrmml (superctr) | **GPL-2.0** | メガドライブ向けの別の MML の文法のコンパイラ (MUCOM88 とは互換でない)。「開発中で互換は保証しない」 |
| 88play (digital-sound-antiques) | **ライセンス表示なし** | 「Open Mucom88 に基づく PC-88 のエミュレーション再生」。TypeScript のようだが README は 1 行 |
| libymfm.wasm (h1romas4)・NINEIGHT Composer | 【報】(未確認) | ymfm の YM2608 を WASM にした例。前者は VGM のプレイヤー、後者は YM2608 向けのブラウザのシンセ |

- 見つからなかったもの: MUCOM88 の MML を許諾の明確な実装 (MIT/BSD/Apache 等) で扱うもの (コンパイラ・MML→VGM/MIDI 変換器)。検索した範囲では、MUCOM88 の MML を扱うものは上の表の Open MUCOM88 系統 (CC BY-NC-SA または GPL-3 とそれが引くコード) だけだった。
- 経路の素材 (チップ側): ymfm は YM2608 を持ち (BSD-3)、**このリポジトリは F2e-3 で ymfm の YM2608 のホスト `apps/fm-audio/common/ymfm_host.cpp` (486 行) を持っている** (書き込みごとに 24 µs 進める・タイマー A/B をホストが回す・FM のチャンネルごとの出力・メーターの値・ADPCM RAM・リズム ROM のイメージの差し替え。`fm-audio.md` の F2e-3 の節)。レジスタ列を渡す口は PMD のドライバと同じ形の 4 つの関数 (`opna_writereg` ほか)。
- MML のテンポの `t` は **FM の Timer B の値**で、OPNA の Timer B の周期式 (YM2608 のマニュアル) に従う。ymfm の `ymfm_set_timer` を受けるホストの仕組みは上のホストが持つ (§2e-3 の記述: タイマー B の周期は書き換えても今の周期を作り直さない)。

## 4. 自前で書く場合の大きさの見込みと音の近さの限界 【推】(測った量は【事】)

測った量 【事】: DX7 の msfa 1,819 行 (§1.3)・mucomDotNET のコンパイラ 8,548 行とドライバ 6,893 行 (§3.4。5 つのチップ・複数ページ・独自拡張を含む実装全体)・ymfm の OPZ 810 行・OPM 539 行・MGS の形式の文書 316 行 (§5)。

- **DX7 の発音**: 自前で書く必要が**ない** (msfa が Apache-2.0 でそのまま取り込める形・WASM の先例あり)。必要なのは (1) SysEx のパーサ (バルク 4104 → 32 ボイス・単音 163・チェックサム検査・チェックサムの合わない dump の扱い) (2) msfa の `UnpackPatch` に渡す 128 バイトの詰め形 (3) ノート ON/OFF と鍵盤の入力 (4) ブロックごとの出力 (msfa は 64 サンプルずつ `compute`)。音の近さ: msfa の自己評価はほぼビット一致 (包絡) を目標とし、DX7 の標準のサンプルレート 49,096 Hz とは別のレートで鳴らす (レートは `init` に渡す)。出力段のフィルタ・DAC の模型は無い 【報】。**聞くための入力は `.syx` に曲が無く、ボイスだけなので、音を出すには何かのノートを与える必要がある** (これは形式の事実: `.syx` に演奏データは入っていない)。
- **DX7 を OPN/OPM の 4 オペレータで近似する経路**: 公開された手法が見つからない (§1.5)。DX7 のアルゴリズム 32 のうち DX9 が使う 8 つ (1・14・8・7・5・22・31・32) は 4 オペレータに落とせる形。それ以外は 6 オペレータの構造を失う。EG・周波数比・スケーリング・ピッチ EG・LFO はパラメータの意味が違う (§1.5)。音の近さの限界は、**公開された評価が見つからないので測る必要がある** 【推】。
- **`.muc` の互換のコンパイラ + ドライバ (自前)**: 素材は MML リファレンス (パート・音符・マクロ・ループ・音色・SSG の包絡・リズム・LFO。ただし完全な構文ではない) と ymfm の YM2608 とこのリポジトリのホスト。実装の部品: (1) パーサ (パート・マクロ・入れ子のループ・タイ・ポルタメント・エコー・リバーブ・`y` のレジスタ直書き) (2) FM の音色の取り込み (テキスト形式・`@%` のレジスタ形式・`voice.dat` (形式は原本の `FmToneEditoe.txt` 側で、**読めていない**)) (3) SSG のソフトウェア包絡・プリセット 16 本 (値はリファレンスに載る) (4) ソフト LFO (`M`)・ハード LFO (`H`) (5) リズム (チップ内蔵の ROM は F4 の代替サンプル)・ADPCM (`mucompcm.bin` や `#pcm` のファイルは**利用者が持ち込む**もので同梱できない) (6) テンポとクロック (`C` と `t`/`T` と Timer B)。**ドライバの細かい振る舞い** (クォンタイズの丸め・ソフト LFO の位相・SSG の包絡の刻み・音量の表・`R` のリバーブの量・ポルタメントの刻み・デチューンの単位) は MML リファレンスに数値の記述が無いので、原本と**同じ音にはならず、近似になる** 【事】(書かれていない所があるという事実) / どれほど違うかは測っていない 【推】。実装の大きさは、原本の同等の機能の全体 (15,441 行の C#) より小さくなる 【推】が、**数字は出せない** (部品の数と、リファレンスに無い細部を測る作業が見積もりを決める)。
- **`.mub` の再生**: 上の経路に加えて、バイナリの項目の形 (音符 < 0x80・休符 0x80〜0xEF・コマンド 0xF0〜0xFF) の解析が要る。公開された記述は非公式で作業中 (§3.3) なので、**コマンドごとの引数の並びを確かめる資料が足りない** 【事】。**原本のドライバのソース (CC BY-NC-SA) を読まずに、`.mub` のコマンドの全部を決める道は、この調査では見つからなかった**。
- **MGS**: 公開仕様 (`mgs-format.md` 316 行・§5) と MGSC の文書で、ドライバの再実装は可能な形が公開されている。ただし文書は MGSC の出力のバイナリを解析したもので、作者自身が「分かる限りでは」と書く。**ドライバの 100 % の仕様ではない** 【事】。

## 5. MSX (KSS 系): MGSDRV と、ほかのドライバ

### 5.1 MGSDRV の配布条件 (原文) 【事】

`https://gigamix.hatenablog.com/entry/mgsdrv/` (GIGAMIX の MGSDRV のページ。最新 ver 3.20・ダウンロード 2020-11-23)。短い引用だけ書く (長い引用は要約):

- 「ライセンス料金は無料です。当クラブは料金を設定していません。」 MSX のコンテンツに組み込むとき、**販売でも無償でもライセンス料は無料**。条件: (1) 「プログラムを改造した形で組み込むことは禁じます。」 (MGSDRV.COM を改変しない。ROM カートリッジ用の固定バイナリへの変換は改造と見なさない。**libkss が無改造で使うのは同じ扱い**と書く) (2) 同梱のテキストを付けるか、クレジット・ヘルプ・Web・マニュアルに **「MGSDRV (C) Ain./Gigamix」** と表示する。
- MGS のデータファイル (`*.MGS`) だけを配るのはこのライセンスの対象外で、クラブへの連絡も要らない。
- **ソース**: 「MGSDRV のソースコードは現状の配布ライセンスに基づき、当クラブから配布することはありません。」MGSC のソースは**紛失**していて機能の追加はできない。
- **AI・逆解析の記述**: 「オリジナルのプログラムファイルを流用・改造して新たなバイナリを生成しない」。オリジナルの MSX-DOS のコマンドの逆アセンブルや、AI の学習・解析への利用は**改造と見なして認めない**と書く。「**新規ドライバの開発は問題ないという判断になります**」(MGS データを公開仕様に沿って鳴らす新しいドライバ)。
- 仕様の文書: 「MGSDRV プログラムインターフェイス仕様書」(Ver 3.15: 外のプログラムが MGSDRV を呼ぶ手順。データ形式ではない。`https://gigamix.hatenablog.com/entry/mgsdrv/api-specifications`・`https://www.gigamix.jp/mgsdrv/MGSDRSPC.LZH`・英語/フランス語訳 `https://www.msx.org/downloads/msxdrv-v320`) と、サードパーティの解析資料 **「MGSDRV v3.xx データ構造 解析資料」(DSA)** = `https://github.com/digital-sound-antiques/mgsc/blob/master/mgs-format.md`。
- MGSC ver 1.11 のマニュアル (`https://z80.msx.click/index.php?title=MGSDRV_MML_11`、Copyright 1992-93 Ain): 「Citation and redistribution are not restricted.」。トラック 0 が音色・制御、1〜17 が音。`@e`/`@r` = エンベロープ・`@s` = SCC の波形 32 バイト・`@v` = 独自の FM 音色・`@#` = ROM 音色の割り当て・マクロは `n = { … }` で `*n` 呼び出し・8 段までの入れ子。

### 5.2 MGS の形式の文書 【事】

`mgs-format.md` (316 行・9.68 KB。ライセンスの表記は文書自身には無く、置かれた repo `digital-sound-antiques/mgsc` は **ISC**。ただし**repo の README は、`mgsc-com.h` が MGSC.COM のダンプで、その著作権は Ain と GIGAMIX にあると書く**。mgsc は C++ だが、**スクラッチのコンパイラではなく、元の `MGSC.COM` を CP/M のエミュレーター (KMZ80、作者が public domain と宣言) で走らせて挙動を再現する**):

- 構成: ASCII ヘッダ (`MGS` + 3 文字の版 + CRLF・題名 + CRLF・EOF 0x1A。版は 300〜313・圧縮版は `A00`〜`A13`)・バイナリヘッダ (マーカ 0x00・フラグ 1 バイト (OPLL のモード・LFO・機種 ID・圧縮)・テンポ 2 バイト (57〜2047)・18 本のトラックのオフセット (2 バイト × 18)・固定 40 バイト)・トラック 0 (音色・エンベロープ・波形・チューニング表・`@m` のテキスト (Shift_JIS))・トラック 1〜17 (音符・休符・テンポ・長さ・クォンタイズ・音量・音色・エンベロープ・デチューン・ポルタメント・ループ・`y` のレジスタ直書き・終端 0xFF)・リズム (トラック 15: BD・SD・TOM・TOP CYM・HH のビットマスク)。圧縮版は LZEXE 系で、解凍の関数は別の repo (mgsrc-js) を指す。
- 出どころは文書の言葉で「作者の知る限り (As far as the author know)」・MGSARC.COM は持っていない・Xyz 氏の形式の文書 (`ylemxyz.ddns.net`) に感謝。バイトの長さが与えられない部分がある (トラックや題名は可変長)。

### 5.3 ほかのドライバ 【事】

- **kss-drivers** (`digital-sound-antiques/kss-drivers`): 「These header files are copyrighted materials.」だけで、ライセンスのファイルは無い。内訳: MGSDRV (`mgsdrv.com` 由来・「MGSDRV (c) Ain./Gigamix」)・KINROU5 (Keiichi Kuroda)・MPK (`mpk106.h`・`mpk103.h`・K-KAZ)・OPX4KSS (Mikasen・「OPLLDriver by Ring」を内蔵)。MoonBlaster は README に無い。libkss の README は「kss-drivers は libkss のライセンスに従わない」と書き、謝辞は MGSDRV = GIGAMIX/Ain・KINROU5 = Keiichi Kuroda・MPK = K-KAZ・OPLLDriver = Ring・OPX4KSS = Mikasen・MBM2KSS と NEZplug = Mamiya・MPK2KSS = Naruto。
- **MPK・KINROU5/MuSICA の `.bgm`・OPLLDriver の `.opx`・MoonBlaster の `.mbm`**: 公開された形式の仕様は**見つからなかった**。見つかったのは: MuSICA の `.BGM` は約 600 本のコレクションの中に `BTO` のマジックの変種があるという書き込み (vgmrips のフォーラム 【報】)・FreeBSD の `file` の magic の「MBMS (MoonSound 版)」のエントリ・MoonBlaster の運用マニュアル (`hansotten.file-hunter.com/uploads/files/mbdoc.pdf`、エディタの使い方でファイルの並びではない)・MuSICA の公式ページ `nerlaska.com/msx/musica.html` (開いていない)。
- libkss は上のドライバの Z80 のコードを、曲の前に足して KSS の画像にして鳴らす (F7 の記録のとおり)。
- msxplay (`digital-sound-antiques/msxplay-js`): README は 1 行・ライセンスの表示なし・MGSDRV の同梱の有無は読めなかった。

## 6. FMP7・MNDRV/NRD・libvgm 【事】

- **FMP7**: 旧い FMP (`.opi` `.ovi` `.ozi`・F3 の対象) と「**まったく別のファイル形式**で、サンプルの拡張子は `.mwi` `.owi` `.pwi`」と書く文書がある (`modland.scenesat.com` の `fmp.txt`)。**FMP7 の公式の MML 文書・ライセンスは見つからなかった**。FMP7 の Neovim プラグイン (制御するだけ)・MDPlayer の「FMP7 の音色の入出力に対応」(FMP.COM と PPZ8.COM が要るのは旧 FMP)。
- **MNDRV・NRD (NRTDRV)**: 仕様もライセンスも**見つからなかった**。MDPlayer の README は `.MND` を X68000 (OPM・OKIM6258) と Mercury Unit (OPNA × 2) 向けと書き、`.PND` を探すと書く。NRTDRV はシャープ X1 向けで OPM 2 個 + AY-3-8910 と mml-guide が書く (マニュアル: `mus.msx.click/index.php?title=NRTDRV_OFFLINE_MANUAL_EN`・読んでいない)。MXDRV (`.mdx`) の形式は vgmrips の wiki にある (MNDRV とは別)。
- **libvgm**: この写しに F5/F6 の記録が無く、調べていない。検索では libvgm の README・LICENSE に当たれなかった (Nixpkgs が「unfree」と分類・FreeBSD の port はライセンス未指定という断片だけ。**どれも原文ではない**)。

## 7. 許諾の事実の整理 (原文が言うこと)

| もの | ライセンスの原文 | GPL 系を許す範囲か (原文を読んだ事実のみ) |
| --- | --- | --- |
| msfa (Google の DX7 エンジン) | Apache-2.0 (COPYING の全文を確かめた。ソースの先頭にも表記) | Apache-2.0 |
| Dexed | GPL-3 (全体)・msfa の部分は Apache-2.0 | GPL-3 / Apache-2.0 |
| webdx7 | MIT (README)・msfa は Apache-2.0 | MIT |
| ymfm | BSD-3-Clause (clone で確かめた) | BSD-3 |
| MGSDRV (原本のバイナリ) | 独自の条件 (§5.1): 無償・無改造・著作権表示・ソースは配らない | **独自の条件** |
| mgsc (`mgs-format.md` の repo) | ISC (ただし `mgsc-com.h` は Ain/GIGAMIX の著作権) | ISC |
| Open MUCOM88・MucomWeb.Play | CC BY-NC-SA 4.0 | **NC を含む** (方針 §10.1 の 7) |
| mucomDotNET | README は GPL-3。同じ README と mml2vgm の README は CC BY-NC-SA 4.0 のコードの改変・CC BY-NC-SA 4.0 とも書く | **README 同士が食い違う** |
| mucomMD2vgm・MDPlayer・mml2vgm | GPL-3.0 (mml2vgm は表に CC BY-NC-SA 4.0 と LGPL の部品を載せる) | GPL-3 |
| kss-drivers の MPK・KINROU5・OPX4KSS | 「著作権のある資料」とだけ。条件の記述なし | **条件が分からない** |
| Kaitai の `.mub` の記述 (gist)・`sysex-format.txt` | 表記なし | **条件が分からない** (事実の記述としては公開) |

## 8. 検索の出どころ (URL)

- msfa: `https://github.com/google/music-synthesizer-for-android` (COPYING・`app/src/main/jni/`・`wiki/`)
- Dexed: `https://github.com/asb2m10/dexed` (README・`source/msfa/`・`doc/sysex-format.txt`・`doc/TX802-SYSEX.pdf`)
- webdx7: `https://github.com/webaudiomodules/webdx7`
- ymfm: `https://github.com/aaronsgiles/ymfm`
- Ken Shirriff の DX7 のチップの逆解析: `https://www.righto.com/2021/12/yamaha-dx7-chip-reverse-engineering.html`
- TX81Z の SysEx: `https://www.manualslib.com/manual/1391625/Yamaha-Tx81z.html?page=69`
- DX7 の MIDI の資料: `https://homepages.abdn.ac.uk/d.j.benson/pages/html/dx7.html`・`…/dx7/manuals/dx7-midi.txt`・`…/dx7/E-midispec.txt`
- DX9 → DX7 のアルゴリズムの対応: `https://gist.github.com/bryc/e997954473940ad97a825da4e7a496fa`
- 変換ツールの議論: `https://gendev.spritesmind.net/forum/viewtopic.php?t=1323`・`https://www.deflemask.com/forum/show-off-your-work/is-there-an-opm-to-sysex-converter/`
- Open MUCOM88: `https://github.com/onitama/mucom88` (README・README-en・`package/readme.txt`・`pc8801src/`・wiki: `MMLReference`・`About-MUCOM88-Windows`・`About-PC-8801-source-code`・`MUCOM88-related-tool`・`About-voice-data-files-and-voice-editor`)・`https://www.ancient.co.jp/~mucom88/`
- MUB の Kaitai: `https://gist.github.com/murachue/f47cd3913944d534deb2ea218c78bc3a`
- mucomDotNET: `https://github.com/kuma4649/mucomDotNET` (clone 時の HEAD `f0403762`。README・`MML.txt`・`ExtendFormat.txt`・`Samples/`)・mucomMD2vgm: `https://github.com/kuma4649/mucomMD2vgm`・MDPlayer: `https://github.com/kuma4649/MDPlayer`・mml2vgm: `https://github.com/kuma4649/mml2vgm`
- MucomWeb.Play: `https://aosoft.github.io/MucomWeb.Play/`・`https://github.com/aosoft/MucomWeb.Play`
- MGSDRV: `https://gigamix.hatenablog.com/entry/mgsdrv/`・`https://github.com/digital-sound-antiques/mgsc`・`…/mgs-format.md`・`https://z80.msx.click/index.php?title=MGSDRV_MML_11`
- KSS: `https://github.com/digital-sound-antiques/libkss`・`…/kss-drivers`
- MML ドライバの一覧: `https://mml-guide.readthedocs.io/other/`

## 9. 読めなかったこと・確かめていないこと

- Yamaha の DX7 のマニュアルの MIDI のデータ形式の節 (公式の `DX7E1.pdf` は 403)。バルクの形は 1993 年の投稿の写しと msfa の展開の関数で確かめた。
- TX81Z の VMEM のバイト数の 2 バイト (`10 00`) の理由・DX21/DX100 の VMEM の個別の資料・TX802 の資料の中身。
- Open MUCOM88 の `license.txt`・ライセンス全文のページ・MML リファレンスの wiki の権利・原本のマニュアル (ディスクの中)・`FmToneEditoe.txt` (`voice.dat` の形式)・`pc8801src` のソースそのもの (読まない方針)。
- MUCOM88 の MML の文字コード (Shift_JIS か UTF-8 か) の確かな資料 (mucomDotNET のサンプルは日本語のコメントを含むが、確かな判定はしていない)。
- MPK・KINROU5・OPX・MoonBlaster の形式と配布条件・MNDRV/NRD の仕様と条件・FMP7 の仕様と条件。
- libvgm のライセンス・F5 (libvgm)・F6 (MDX)・F8 (GME) の記録 (この写しに無い)。
- Y12Manager・DXconvert・VOMP・libymfm.wasm・NINEIGHT のライセンスと中身。
- msfa の音と実機の DX7 を耳や波形で比べること (自分では測っていない)。Dexed のフォーラムの書き込みは逸話。
- 6 オペレータを 4 オペレータに落とす近似の評価 (公開された評価は見つからなかった)。
- 自前の実装の大きさの数字 (§4 は測った行数を並べただけで、見積もりではない)。
