# 省いた変種の残り (V1b・V2a)・波形の fst/ghw とオシロの wfm (W1)・カメラ RAW と WPS (S1b) (2026-12-07)

plan `preview-format-candidates-r3-2026-12-05.md` の V1 (R5 の変種) のうち V1b・V2a、Q8 で見本が無く残した fst・ghw・wfm (W1)、S1 のうちカメラ RAW と WPS/Works (S1b)。
どれも既存のビューアと既存の kind に足した。新しいビューアは無い (V2a の鍵盤 `BankKeyboard` は SoundBank の部品)。12-05 に書き、一時停止のあと 12-07 に 1 回の取り込みで合わせた。

## V1b 画像・3D・ゲーム・リズムの変種

- 3D: `.md5anim` (骨組みの線をフレームごとに動かして再生。面は無い)・バイナリの DirectX `.x` (`bin ` の形。tzip/bzip の圧縮形は見本が無く行っていない)。
- ガウシアン・スプラット `.ksplat` の圧縮レベル 1・2 (バケットと半精度。SH は今までどおり読まない)。
- 刺繍 `.hus` `.vip` (Husqvarna Viking、LZH の 3 本のストリーム。VIP は色表を鍵で戻す)。
- BMS の `#RANDOM`/`#IF`/`#ELSEIF`/`#ELSE`/`#ENDIF` の入れ子と、分岐の目の選択 (`RhythmChartPreview.tsx`)。
- 光造形の `.goo` (Elegoo) と、CTB v3 以降の XOR の暗号 (鍵はヘッダにある)。CTB の AES の版 (0x12fd0107) はスライサーの鍵を配ることになるので情報だけ。
- PICO-8 `.p8.png` の新しい圧縮 (pxa)。
- 行わなかった: `.clr` (NSColorList、見本も確かな仕様も無い)・Vegas `.veg`・圧縮の DirectX `.x`。

## V2a 音と Anycubic

- CRI HCA の復号 (`audioExtra/hca.ts`・`hcaTables.ts`): 暗号なし・型 1 は鍵なしで鳴る。型 56 は鍵の欄 (鍵は同梱しない)。AWB の副鍵も扱う。AWB/ACB の中の HCA も同じ道。
  数表は vgmstream の clHCA から作り、`THIRD_PARTY_NOTICES.md` にその許諾の全文を足した。**本物の HCA は取れず、自作の合成 5 本で最後まで復号できることだけを確かめた** (耳での確認は user-actions)。
- Wwise の Vorbis を標準の Ogg Vorbis に組み直して `decodeAudioData` で鳴らす (`wwiseVorbis.ts`)。packed codebooks の表 (`wwiseCodebooks.ts`) は ww2ogg (BSD-3-Clause) のもので、
  `THIRD_PARTY_NOTICES.md` に節を足した。
- GigaStudio `.gig`: 楽器・領域・次元領域の木と、無圧縮と圧縮 (`eWAV`) の再生。SoundBank の下に鍵盤 (`BankKeyboard`、DLS にも出る)。鍵とベロシティでゾーンを引き、ループは押している間伸びる。
  v3 の独自のベロシティの分割・エンベロープ・フィルターは反映しない (画面の注記で言う)。圧縮の復号器は自作の符号化器との往復だけで確かめた (本物の見本は 3 本とも無圧縮)。
- Anycubic `.pwmo` `.pwmx` `.pwms` `.pwma` `.pwmb` (版 1〜518、pw0 の層を `slice/anycubic.ts` で)。pws の層は情報だけ。

## W1 fst・ghw・wfm

- `vcd` の kind に `fst` (GTKWave。zlib・LZ4・fastlz・二重 LZ4・gzip の包み、エイリアスの表 1・2) と `ghw` (GHDL。型の表・レコード・配列・列挙・整数・実数)。
  どちらも `vcd/waveBuilder.ts` で `VcdFile` を組み、既存の `VcdPreview` で描く。
- `signalInstrument` の kind に `.wfm`: Tektronix の WFM#001〜003 (FastFrame は枠ごと、IQ は I と Q、デジタルは線ごと) と Rigol の DS1000D/E/Z (`signalPlot/wfm.ts`)。
  頭の印が合わない `.wfm` (Rigol DS2000 以降・DHO) は sniff が断り、テキスト/16 進で開く。
- DS1000Z の縦のオフセットは近似 (CSV との差の中央値が 0.2〜0.9 V)。式を決められず、情報の欄に「vertical offset is approximate」と出す。
- 確かめたこと: FST は wellen の見本 9 本 (systemc の 3 通りの包みを含む) を対の VCD と変数ごとに突き合わせて全部一致。GHW は 12 本のうち 11 本を読めた
  (`ghdl_issue_538.ghw` は長さの決まらない配列の信号で、解析の失敗の文を出して止まる)。Rigol DS1052E は CSV と全点一致、Tektronix は別実装で頭の値を突き合わせた。
- 行わなかった: lxt・lxt2 (見本も仕様も無い)・Rigol DS2000/DS4000/DS6000/DHO・GHW の bzip2 の包み。

## S1b カメラ RAW と WPS/Works

- カメラ RAW 15 個 (`.3fr` `.dcr` `.erf` `.fff` `.iiq` `.kdc` `.mef` `.mos` `.mrw` `.nrw` `.pef` `.rwl` `.sr2` `.srf` `.srw`) を、ほかの RAW と同じくサーバーが ImageMagick (LibRaw) で
  派生にする: `core/src/media_types.rs` の行・`imagemagick.rs` の coder・`thumbnail_maker.rs`・`photo_derivatives.rs`・`setup/container/10-packages.sh` の ImageMagick の policy。
- `.dcr` は Director の保護された映画 (Q9 の `projectTree`) と共有する。サーバーは先頭が TIFF のときだけ写真にする (`media_types.rs` の `SHARED`)。画面は `project-tree` の sniff
  (RIFX/XFIR) が先に当たり、外れたら画像の行へ落ちる。チャットの添付の表 (`chat/ui/fileKind.ts`) には中身を見ないので `.dcr` を入れていない。
- 調べている途中で、ImageMagick 7.1.2-18 の LibRaw の coder が `nef:fd:N` で「Input/output error」になり、既存の RAW (`dng` `arw` `cr2` `cr3` `nef` `orf` `raf` `rw2`) も
  `/dev/fd/N` からは読めないことが分かった。RAW の coder を全部 `READ_BY_NAME` (変換用の作業場所に写して名前で渡す。EXR と同じ道) にした。**dev の実機では未確認** (user-actions)。
- `.x3f` (Sigma) と `.gpr` (GoPro) は ImageMagick 7.1.2 + LibRaw 0.21.5 が復号できず対象外。
- WPS Office (`.wps` `.wpt` `.et` `.ett` `.dps` `.dpt`) と Microsoft Works の `.wps` を `office` の kind に足し、Collabora で開く。Kingsoft の 2005 以前の独自の `.wps` は読めないことがある。
- Bink 2 は行わない (ffmpeg に復号器が無い)。

## 共有のファイル

kind (`threeD`・`embroidery`・`sliceFile`・`vcd`・`signalInstrument`・`image`・`office`)・`SERVER_THUMBNAIL_EXTENSIONS`・`chat/ui/fileKind.ts`・Registry の `signalPlot` の sniff に `wfm`・
翻訳 (ja/en。V2a で使われなくなった `gigNoPlay`・`hcaHeaderOnly`・`wwiseVorbis` は消した)・`docs/frontend-preview.md`・`e2e/viewer-smoke.samples.json`・`THIRD_PARTY_NOTICES.md` (ww2ogg と clHCA)。

## 確かめたこと

- tsc 0・eslint 0・`src` 全体の vitest (落ちたのは既知の cssModules の 3 件と、まだ取り込んでいない束の番人だけ)。コミットの前に、ステージした木だけで tsc と番人を流した。
  バックエンドを読む番人 (`serverThumbnailExtensions.test.ts` ほか) は作業ツリーで流して通った。`cargo test -p rag-core media_types` と fs の `imagemagick`・`thumbnail`・`photo_derivatives` も通った。
- 画面: 本番ビルドで `e2e/viewer-smoke.mjs` のこの回の 19 行が通った (md5anim・バイナリの `.x`・goo・hus・vip・p8.png・BMS・gig・wem・hca・pwmx・pwmb・fst・ghw・Tektronix と Rigol の wfm ほか)。
  カメラ RAW と WPS はサーバーが要るので smoke では開けない。
- 確かめていないもの: 本物の HCA・圧縮の gig・本物の hus/vip/goo/CTB の暗号・ksplat の本物・DS1000D の判定 (見本 1 つ)・DS1054Z の縦のオフセット・RAW と WPS の dev の画面。
