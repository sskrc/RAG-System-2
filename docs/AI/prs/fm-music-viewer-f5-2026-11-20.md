# FM 音源ビューア F5: 記録のエンジン (`vgm`・`.vgm` `.vgz` `.s98` `.gym` `.dro`) (2026-11-20)

方針: [fm-music-viewer-remaining-2026-11-15.md](../plan/done/fm-music-viewer-remaining-2026-11-15.md) の F5 と「決め」(libvgm は使わない・自前のプレイヤー・ファイルに許諾の表示があるコアだけ・表示が無いチップは「未対応」)。事実: [research](../research/done/fm-music-viewer-2026-11-14.md)・[チップの核の選び](../plan/done/fm-chip-core-choice-2026-11-15.md)。雛形: [F8](fm-music-viewer-f8-2026-11-15.md) (GME)・[F14c](fm-music-viewer-f14c-2026-11-15.md) (ymfm のチップだけの WASM)。**実装・検証まで。耳での確認は F13。写し (`~/fm-f5c/`) でコミットし、push・Release・タグは作っていない。**

## 1. 使うコアの許諾の表示 (原文を取り直した)

各ファイルの先頭を 2026-11-20 に取り直した (ymfm は固定したコミットの raw、ほかは master)。

| コア | ファイルの先頭の表示 | 使ったか |
| --- | --- | --- |
| ymfm (`ymfm_opn.h` `ymfm_opl.h` `ymfm_opm.h` `ymfm_opn.cpp`) | 「BSD 3-Clause License / Copyright (c) 2021, Aaron Giles」 | **使った** (YM2612・YM2151・YM2413・YM2203・YM2608・YM2610/B・YM3812・YM3526・Y8950・YMF262) |
| Nuked-OPN2 `ym3438.c` | LGPL 2.1 以降 (Copyright 2017-2022 Nuke.YKT) | **使っていない** (試験の参照にだけ) |
| Nuked-OPL3 `opl3.c` | LGPL 2.1 以降 (2013-2020) | 使っていない |
| Nuked-OPLL `opll.c` | **GPL 2 以降** (LGPL ではない) | 使っていない |
| MAME `sn76496.cpp` | `// license:BSD-3-Clause` `// copyright-holders:Nicola Salmoria` | 使っていない (MAME の枠組みが要る。**先頭 30 行のチップの説明の注釈を読んだ**) |
| `emu2149.c` `emu76489.c` | **ファイルの中に許諾の文が無い** (著作権の行だけ。リポジトリの `LICENSE` は MIT: KSS のエンジンはそれに頼っている) | 使っていない (試験の参照にだけ) |

**DEFLATE の展開は zlib の `contrib/puff` (`puff.c`・`puff.h`、v1.3.1 のコミット `51b7f2ab…`、zlib の許諾が `puff.h` の先頭にある) を原文のまま使う** (親の判断 2026-11-20: 最初に書いた似せた自作はやめた)。sha256 は `engines.json` の上流 `zlib-puff` に固定、許諾文は `licenses/Zlib-puff.txt` と `THIRD_PARTY_NOTICES.txt`・`notices.json`。展開後の大きさの上限などの守りは puff の外 (`inflate.cpp` が渡す出力バッファの大きさ・container の検め)。

**SN76489 と AY-3-8910 は自前で書いた** (他のエミュレータのコードを読まずに。仕様は一般的な知識)。FM は**全部 ymfm**。設計の例「OPN2→Nuked」は**採っていない** (親が了承: ymfm 統一は BSD-3 で表示がある)。Nuked-OPN2/OPM/OPL3 (LGPL-2.1 以降) を核にすることは残りに書いた。ymfm に統一した理由は、上流が 1 つ (束の表示が増えない)・書き込みの API が全チップで同じ・核の選び (F2e) が ymfm を既定にしたこと。YM2612 の ymfm と Nuked-OPN2 の波形の相関は 1.0000 (下)。

## 2. 作ったもの

| 場所 | 中身 |
| --- | --- |
| `apps/fm-audio/vgm/` (**新規**) | `song.h`/`song.cpp` (5 形式のパーサ・`Cursor`・全体の走査)・`chips.h`/`chips.cpp` (チップ・SN76489・AY)・`inflate.h`/`inflate.cpp` (gzip・zlib の入れ物と puff の呼び出し)・`wrapper.cpp` (`fmvgm_*`・プレイヤー・DAC ストリーム・状態)・`build.sh` |
| `engines.json`・`notices.json`・`THIRD_PARTY_NOTICES.txt`・`licenses/Zlib-puff.txt` | `vgm` の行 (上流は `ymfm` と `zlib-puff`)・出どころの表示 (事実だけ) |
| `scripts/fm-audio/vgm-test/` (**新規**) | `make_fixtures.py`・`fixtures/` (自作の 22 曲)・`vgm-client.mjs`・`vgm-engine.test.mjs` (46 件)・`golden-vgm.json`・`reference.sh`/`reference.py`・`native/` (`build.sh`・`harness.cpp`・`fuzz.inc`・`ref.cpp`) |
| `scripts/tests/test_fm_audio_vgm.py` (**新規**) | 14 件 (行・ビルドの一覧・出どころ・ラッパーのポインタの検め・ページとラッパーの状態の並び・WASM の試験・フィクスチャの再現) |
| ページ | `vgmView.ts`・`vgmCore.ts`・`vgmState.ts`・`vgmRuntime.ts`・`vgmEngineView.ts`・`engines/vgm.worker.ts`・`fmEngines.ts` の行・`fmEnvironment.ts`・翻訳 8 キー (`preview.fmMusic.vgm`)。**画面の殻は変えていない** (見出しの注意書き `caveat` を使う) |
| 試験の更新 | `fmEngines.test.ts`・`registry.test.ts` (`vgm` `vgz` `s98` `gym` `dro` を取る・`xgm` は取らない)・`fmMusicLocales.test.ts` (149)・新規 `vgmView.test.ts` (10)・`vgmEngine.test.ts` (5、本物の WASM) |
| `docs/fm-audio.md` | 「記録のエンジン」の節 |

## 3. 作りの要点

- **全体を 1 回走査する**: ヘッダを読んだあと `Cursor` で最後まで (操作ごとに最低 1 バイトを使うので、仕事はファイルの大きさに比例)。定義の無い VGM コマンド・長すぎる S98 の可変長・GYM の不正なバイトは `format`。時間の進まない操作が 100 万を超えるものは `stalled`。長さ 30 分で止める。ここでループ点・長さ・データのブロック (YM2612 のバンク・ADPCM のメモリ) が決まる。
- **ループ**: VGM は `ループ オフセット`、S98 は `ループのオフセット`、GYMX は `ループのフレーム` から。ループの本体に時間が無ければ「ループ無し」。VGM の Loop base・Loop modifier は有効なループ数に使い、画面へ返すループ数は**セッションの回数**に揃える (有効な数が少ないと曲が終わらなくなるため)。最後に 1 秒の余韻。
- **GYM の DAC**: 1 フレーム (1/60 秒) の中の `0x2A` の書き込みは、フレームに均等に散らす (そのままだと 1 時点に集まり最後の 1 つしか鳴らない)。
- **DAC ストリーム** (VGM `0x90`〜`0x95`): YM2612 の DAC だけ。同時 8 本・レート 192 kHz まで。
- **ミュート**: 声 64 を 2 語で (`mask.opna`=0〜31・`mask.ppz8`=32〜63)。
- **メーターは目安** (レジスタから)。

## 4. 検証

| | 結果 |
| --- | --- |
| WASM の Node の試験 | 47 件 (ヘッダ・GD3・S98 のタグ・長さとループ・ループ数の報告・シークが通しと同じ・呼び出しの大きさに依らない・ミュート・DRO の左右・YM2608 のリズムの画像・DAC のバンクとストリーム・GYM の DAC の散らし・状態・拒否 (爆弾・大きさ・ポインタ・チップが多すぎる・30 分・100 万書き込み)) |
| ゴールデン | 17 曲の 1 秒の PCM。**ネイティブ (ASan+UBSan) の PCM と WASM の PCM が 17 曲とも同じ** |
| 参照 | YM2612: ymfm と Nuked-OPN2 の波形の相関 **1.0000** (遅れ 4。音量は定数倍: Nuked は 9 ビット出力で +16.9 dB の差。比べたのは形)。SN76489: 2 つの音の周波数が emu76489 と一致 (440.40・665.84 Hz)・2 つの音の音量差 −8.00 dB 対 −8.09 dB・3 倍音 −9.55 対 −9.80 dB。AY-3-8910: 周波数が emu2149 と一致・音量比 −15.06 dB が一致 |
| fuzz (ASan+UBSan、構造を意識した生成。puff に替えたあと) | 種 61〜63 (6,000 件) と 81〜84 (最終のコードと生成で 8,000 件) で穴 0・遅い件 0。以下は替える前の記録 (自作の inflate だったとき) — | 種 21〜56 の 6 種 + 先の種 1・11〜14 の **約 22,000 件・穴 0・遅い件 0**。形式ごとの読み込めた件は vgm 約 41%・s98 約 49%・gym 約 18%・dro 約 50%・vgz 約 12% (最後の 6 種で 12,000 件、DAC ストリームの一式を生成する前の 4,500 件を含めない) |
| 変異のうち inflate の分 (puff に替えたあと) | (1) `inflate_raw` が puff に渡す出力の大きさを 2 倍にする → ASan・(2) gzip の FNAME の走査の検めを外す → ASan・(3) GYMX の `packed_size` が残りより大きい検めを外す → ASan (ヒープの溢れ)。**同等の変異 2 件** (xlen の検め・gzip ヘッダの終わりの検めは、puff が自分の入力の長さで止まるので外しても何も起きない)。爆弾の種 `fixtures/bomb.vgz` と gzip ヘッダのフラグを壊す生成を足して (1)・(2) が当たるようにした (最初の生成では (1) が当たらなかった: 展開が上限に届くファイルが fuzz に無かった) |
| 変異 (その他。穴に効くもの 5 件、塞いだ検めを外して fuzz が当たるか。自作の inflate のときの M2 は puff に替えて無くなった) | M1 データブロックの大きさの検め → ASan (memcpy の溢れ)・M2 inflate の距離の検め → ASan・M3 S98 のデバイス番号の検め → UBSan (範囲外の添字)・M4 ROM の開始位置の検め → ASan (SEGV)・M5 ストリームの位置の検め → ASan (SEGV)。**M5 は最初の fuzz では当たらなかった** (ストリームの一式 `0x90`〜`0x93` が揃う確率が低い): 一式を作る生成を足して当たるようにした |
| ページ | vitest: `FmMusic/` と `registry.test.ts` 51 ファイルが通り、`vgmView.test.ts` 10・`vgmEngine.test.ts` 5・`fmEngines.test.ts`・`fmMusicLocales.test.ts` も通る (他のエンジンの WASM が無い写しなので、そのエンジンの試験 8 ファイルは skip)。`tsc -p tsconfig.app.json` 0・eslint 0 |
| Python | `test_fm_audio_vgm.py` 15 件 (puff が zlib の原文のままであること・フィクスチャが生成器と同じであること)。`test_fm_audio.py` は**部分ビルドの写し**では「束に engine ... がありません」で落ちる (全エンジンの束では通る。この変更の前からの癖) |

## 5. 見つけた穴・直したこと (子の自己点検)

- 最初の fuzz では DAC ストリームの穴を見つけられていなかった (変異 M5)。ストリームが 256 本・1 MHz で動くと 1 フレームに数千の書き込みになる (仕事量の穴): 同時 8 本・192 kHz に制限。
- データブロックと ROM の確保が**ブロックごとに丸ごとの realloc** で、ブロックを何千も並べるとコピーが何千回になる: 2 倍ずつ伸ばす。
- PSG のクロックが大きいと 1 出力フレームの数えが増える: 8 MHz まで。`/8` の分周を外した SN76489 はクロック/2 (VGM ヘッダの「bit 3」)。
- 二重チップのクロックが違う (拡張ヘッダ) ときの第 2 チップ: 拡張ヘッダのクロックを使う。

- **`make_fixtures.py` が空のままコミットされていた** (参照の節の編集で `open(p,'w')` が読む前にファイルを空にした)。フィクスチャは残っていたので気付かず、「フィクスチャが生成器と同じ」の Python の試験も空の生成器では通ってしまう形だった。生成器を書き直して 22 ファイルがバイトまで同じになることを確かめ (GYMX だけ `packed_size` の意味を直したので違う)、試験は「生成器が全フィクスチャを作ること」も見るようにした。

## 6. ライセンス・方針の判断 (親が決めた: 2026-11-20)

- **inflate: zlib の puff.c を原文のまま使う**ことにした (似せた自作はやめた)。固定は `engines.json` の上流 `zlib-puff` (madler/zlib v1.3.1 のコミット `51b7f2abdade71cd9bb0e7a373ef2610ec6f9daf`・tarball の sha256 `d9e270d4…3a522`・許諾の元は `contrib/puff/puff.h` の先頭の zlib の文)。ビルドは `build.sh` が `puff.c` を `emcc -std=gnu11` で、ネイティブは `native/build.sh` が `gcc` で、tarball のまま (パッチ無し) 組み込む。puff の出力バッファの大きさが上限: 24 MiB を超える展開は `ERR_SIZE` (puff が 1 を返す)、GYMX は 24 MiB 以内。puff は `setjmp`/`longjmp` を使う: Emscripten の既定で通った (WASM の試験 47 件)。
- 「他のエミュレータのコードを読まずに書いた」とは書けない → 出どころの表示に**読んだもの**を書いてある (親が正しいと確認)。
- 試験の参照に Nuked-OPN2 (LGPL-2.1 以降)・emu76489・emu2149 (MIT) を取る。束には入らない。
- FM を全部 ymfm にしたのは親が了承。設計の F5 の行に「Nuked は使わなかった。理由」を書いた。

## 7. 仕様の取り直し (S98・GYM。記憶で書いたままにしない)

| 形式 | 取れたもの | 突き合わせの結果 |
| --- | --- | --- |
| S98 v3 | 「S98V3仕様書 2006/05/15版」(vgmrips の写し `vgmrips.net/mirror/s98spec3.txt`・Internet Archive 経由。Mamiya 氏の v2 草稿とその v3 の拡張) | ヘッダ・デバイス表 (種別 0〜9・15・16)・コマンド (`00..` が normal・`01..` が extend・`FF`/`FE`(可変長 +2)/`FD`)・タグ (`[S98]`・名前の大文字小文字を区別しない・BOM は**タグ識別子の直後**)・DEVICE COUNT の上限 64 は合っていた。**直したもの**: (1) DCSG のレジスタ 0 がデータ・**1 が Game Gear のステレオ** (normal/extend で分けない)。(2) タグ名の大文字小文字。(3) デバイス数の上限を 16 から 64 へ (仕様の上限。鳴らすチップは 16 まで)。PAN (モノラルデバイスの左右のミュート) は**使っていない** |
| S98 v1 | v3 の仕様書の V1 についての記述 (COMPRESSING 廃止の注・DEVICE COUNT 0 は OPNA 1 つ) と、**実物** (下) | 実物の v1 のヘッダ (分子・分母 0 = 既定の 10/1000・タグ 0x40・ダンプ 0x80) を受け付ける |
| S98 v2 | 草稿 (`s98spec2.txt`) は Internet Archive の写しが HTML の殻で読めなかった | **版 2 は鳴らさない** (`unsupported`) |
| GYM・GYMX | vgmrips の「GYM File Format」(Internet Archive 経由) | コマンド 0〜3・ヘッダ 428 バイトの項目 (song・game・publisher・emulator・dumper・comment・loop_start) は合っていた。**直したもの**: `packed_size` は**圧縮した後の大きさ** (展開後ではない)。展開後の大きさの上限は 24 MiB (puff の出力バッファ)。フレームは NTSC 1/60 秒 (PAL の 1/50 は見分けられない: ヘッダに地域の項目が無い) |
| DRO | ModdingWiki の「DRO Format」 (先に読んでいた) | 実物の DRO で 0.1・2.0 を確かめた。**版番号の無い古い配置** (署名のあとに長さ (ms)・長さ (バイト)・ハードウェアの 1 バイトが直に続く: AdPlug の `dune1_v0.dro`) は仕様書に無く、`unsupported` で断る |
| VGM | VGM Spec v1.70 (先に読んでいた) | 変更なし |

**実物で流した** (曲はリポジトリに入れない。落ちない・鳴ることだけを見た。耳ではない):

| 形式 | 実物 | 結果 |
| --- | --- | --- |
| VGZ | libgme の tarball の `test.vgz` (DefleMask 製の VGM 1.60・YM2612+SN76489) | 開く・鳴る (ピーク 15300・無音のフレーム 0) |
| S98 v1 (YM2608) | Zophar's S98 の「Albatross (PC-88)」の 3 曲 | 開く・鳴る・長さ 1.9〜3.5 分 |
| DRO 0.1 (OPL2) | AdPlug の `test/testmus/doofus.dro` | 開く・鳴る・長さ 2.8 分 (ヘッダ 167.5 秒と合う) |
| DRO 0.1 (OPL3) | 同 `samurai.dro` | 開く・鳴る (YMF262) |
| DRO 2.0 | 同 `dro_v2.dro` | 開く・鳴る・長さ 221 秒 (ヘッダの 221,239 ms と合う) |
| DRO (古い配置) | 同 `dune1_v0.dro` | `unsupported` (上の表) |
| **GYM** | **取れなかった** | Internet Archive の「GYM Archive」(Zophar 2006) は RAR (2.x) の詰め合わせで、この機械の `7z` では展開できなかった (`unrar` が無い)。AdPlug・libgme・vgmrips の GYM は見つからなかった。**自作の曲 (`raw.gym`・`x.gym`) だけで確かめた** |

## 8. 見られなかったこと・残り (F5 の残りとして記録に残す)

- **耳での聴き取り: F13**。メーターの目安・SN76489 と AY の音量表・FM と PSG の釣り合いは耳で決める。
- **GYM は実物で確かめていない** (上)。**S98 の v2・PAN・v3 の実物** (v3 は実物を取っていない: Albatross は v1) も。
- **レジスタからの音色の再構成** (F5 の行にある): 音色のパネルは「表がありません」のまま。
- **Nuked-OPN2/OPM/OPL3 を核にする選択**: 今は全部 ymfm。
- **鳴らしていないもの**: Sega PCM・RF5C68/164・PWM・YMF278B (OPL4)・YMF271・YMZ280B・K051649/K052539 (SCC)・Game Boy・NES・HuC6280・Pokey・QSound ほか全部 (「未対応」として名前を出す)、T6W28、圧縮されたデータブロック、PCM RAM の書き込み、YM2612 以外への DAC ストリーム。
- **ADPCM-B の YM2608 のメモリは 256 KiB の固定**・YM2610 の ADPCM-B の再生の細部は耳と実曲で。
- **速い機械以外での実時間**: 測っていない。ymfm のチップは入り組んだ曲で 2 つのチップ (OPNA + OPM など) を同時に動かす。
- **実ブラウザの確認 (`source-probe`・`viewer-probe`)**: やっていない (`vitest` の本物の WASM までの確認)。
- **`.xgm`** は取らない (行は無い)。
