# FM 音源ビューア F11: 音色ファイル `.opm` `.tfi` `.dmp` `.y12` の表示 (2026-11-20)

方針: [fm-music-viewer-remaining-2026-11-15.md](../plan/open/fm-music-viewer-remaining-2026-11-15.md) の F11。雛形: [F14a](fm-music-viewer-f14a-2026-11-15.md) (`.syx` の音色ビューア)。
**実装・検証まで。耳での確認は要らない (鳴らさない)。実ブラウザでの目視は行っていない (jsdom の描画の試験まで)。コミットは写し (`~/fm-f11`) でして push していない。**

## 決め

| 決め | 内容 |
| --- | --- |
| 表示だけ。試聴はしない | `syx.wasm` が受けるのは DX7 (msfa) と TX81Z (ymfm の OPZ) の音色だけ。OPN の SSG-EG・OPM の DT2・DT の形を載せるには、ラッパー・ゴールデン・fuzz をやり直すことになり、「無理なく載る」とは言えない。エンジンも WASM も足していない |
| 4 つとも**共有の拡張子**にした (ページと server の両方) | 以前は 4 つとも専有 (`FORMATS` の `song(..)` の行・`fmMusic`) だった。印が無いので、`.dmp` に限らず他のファイルを奪う。`.dmp` は Windows のミニダンプ (`MDMP`) などでもあり、`.tfi` `.y12` は長さだけ・`.opm` は印の無いテキスト。**形式の長さ + 全欄の範囲**で見分ける (下) |
| `.dmp` は FM の 4 オペレータだけ取る | マクロの音色 (SMS・NES・Game Boy・PC Engine・C64) にはオペレータが無い。取らない (開く前に見分けるので他のビューアに残る)。取る形: 版 11 (`0B` 機種 モード=FM 演算数 ...、機種は 2=Genesis か 8=YM2151、51 バイト)・版 10 (機種の欄なし、50 バイト)・版 9 (演算数の欄、51 バイト)。`DT` の欄は YM2151 だと `DT2<<4 \| DT` |
| ページと server の sniff | `voiceFileSniff.ts` と `core/src/song_text.rs` (`looks_like_dmp`・`_tfi`・`_y12`・`_opm`)。同じ例を両方の試験が持つ。server は名前だけでは何も取らない (`SHARED` の行) |

## 形式の読み方 (事実。出どころ)

| 形式 | 読み方 | 出どころ |
| --- | --- | --- |
| `.tfi` | 42 バイト: ALG・FB・オペレータ 1〜4 が 10 バイトずつ (MUL・DT・TL・RS・AR・D1R・D2R・RR・D1L・SSG-EG)。DT は 0〜7 で 3 が「なし」。SSG-EG は 8 未満が無効 | Shiru の説明 (spritesmind.net の TFM Music Maker の話題の 2007 年の投稿) と、Furnace の `loadTFI` (読んだ順序の確認のみ。**コードは写していない**) |
| `.y12` | 128 バイト: 16 バイトのブロック 4 つ (DT/MUL・TL・RS/AR・AM/D1R・D2R・SL/RR・SSG-EG) の後に ALG・FB。**どのブロックがどのオペレータか、書いた資料が見つからなかった**: 画面は `#1`〜`#4` と呼び、アルゴリズムの図は描かない | 同じ Shiru の投稿 (ファイルを調べて書いたと自分で述べている)・Furnace の `loadY12` (AM と SSG-EG の位置)。Furnace の DT の読み替え (`(3 + dt) & 7`) は、コメントが `???` で、5〜7 の負の値を読み違える形なので採らず、レジスタの意味 (0〜3 が +、4 は 0、5〜7 が -1〜-3) で読む |
| `.dmp` | 上の決めの形。欄の順: MULT TL AR DR SL RR AM RS DT D2R SSGEG | DefleMask の仕様 `DMP_SPECS.txt` (版 11)・`DMP_SPECS_0x0A.txt`・`DMP_SPECS_0x09.txt`。**DT の中心 (3 が 0) は仕様に書いていない**: TFM の説明と Furnace の保存 (内部の値を書く) に合わせて 3 を 0 と読み、画面に注を出す |
| `.opm` | VOPM のテキスト: `@:n 名前`・`LFO: LFRQ AMD PMD WF NFRQ`・`CH: PAN FL CON AMS PMS SLOT NE`・`M1:` `C1:` `M2:` `C2:` (`AR D1R D2R RR D1L TL KS MUL DT1 DT2 AMS-EN`)。M1 C1 M2 C2 を OP1〜OP4 (図の順) と読む。`//` の行は読み飛ばす | 画面が書く `.opm` (`fmToneFormats.ts`) と同じ形・Furnace の `loadOPM` (行の種類の確認のみ)。M1 C1 M2 C2 の順は、`fmToneFormats.ts` の冒頭の説明 (YM2151 のレジスタ上は M1 M2 C1 C2) と同じ |

ライセンス: Furnace (GPL-2+)・`ym-voice` (ISC) は**読んだだけで、コードも表も取り込んでいない** (配置を事実として書き直した)。`notices.json`・`THIRD_PARTY_NOTICES.txt` に足すものは無い。

## 作ったもの

| 場所 | 中身 |
| --- | --- |
| `voiceFileSniff.ts`・`core/src/song_text.rs` | 4 つの sniff (ページと server)。`.opm` は 64 KiB の頭に `@:` と `CH:` と 4 つの演算子の行が全部ある・NUL なし |
| `voiceFileParse.ts` | 4 形式の読み手。欄ごとに範囲へ寄せて警告 (`warnings`)・名前は印字できない文字 (制御・行区切り・向きを変える印) を空白にして 48 文字まで・Shift_JIS も読む (UTF-8 で読めないとき)。上限は定数: ファイル 256 KiB・音色 1,024・1 行 1,024 文字 |
| `voiceFileEnvelope.ts` | エンベロープの略図 (点列。AR → D1R で D1L まで → D2R → 鍵を離す → RR)。**音ではなく、パラメータの略図** (幅は時間でなくレートが遅いほど広い・高さは目盛りに比例) と画面に書く。どんな数でも 0〜1 の中 |
| `FmVoiceFileViewer.tsx`・`.module.css`・`voiceFileView.ts` | 画面 (音色の一覧・表・アルゴリズムの図 (既存の `FmAlgorithmDiagram`)・エンベロープ)。エンジンの無い view (`FmEngineView.voiceFile`)。`createEnvironment` は投げる (プレイヤーは作られない) |
| `fmEngines.ts`・`FmMusicSource.tsx`・`fmView.ts`・`fileExtensions.ts`・`media_types.rs` | 行 4 つ (`voice-opm` ほか。`noticesId` は `voice-files`: 「このプレイヤーについて」は出さない)・`voiceFile` の分岐・4 つの拡張子を専有から共有へ |
| ロケール (ja・en) `preview.fmVoiceFiles` | 画面の言葉 |
| 試験 | `voiceFileSniff.test.ts`・`voiceFileParse.test.ts`・`FmVoiceFileViewer.test.tsx`・`fmVoiceFilesLocales.test.ts` (新規)。`fmEngines.test.ts`・`fileExtensions.test.ts`・`fmSongRows.test.ts`・`registry.test.ts` は表の行に合わせて直した。Rust は `song_text`・`media_types` |

## 検証

- **sniff の突き合わせ**: ページ (vitest) と server (cargo test) の両方が同じ例 (正しい 4 形式・版 9/10/11・YM2151 の DT2・範囲外・長さ違い・Windows のミニダンプ・NUL・別の文章) を持つ。突き合わせ用の一時の試験は流していない (固定の例のみ)。
- **読み手の fuzz** (`voiceFileParse.test.ts`): 良いファイルの欄を端の値 (0・最大・最大+1・127・128・255 ほか) か乱数で書き換えた壊れたファイルを、`.tfi`・`.y12`・`.dmp` (版 11 の Genesis・YM2151・版 10) の 5 つの種類 × 3 つの種 × 900 件・どんな長さのどんな列でも投げない 900 件・`.opm` を行の形で壊したテキスト (欄の値の差し替え・行の切り詰め・行の欠け・逆順) 3 つの種 × 900 件。どの結果も不変条件 (全欄が範囲の中・DT が -3〜+4・名前に隠れた文字が無い・エンベロープが 0〜1) を守り、ページの sniff が取るものを読み手が読む。**「0」は穴が無い証明ではない**: 読み手は欄を範囲へ寄せるので、範囲外の値は警告になって通る。
- **変異** (7 件。1 つずつ入れて試験を流し、戻した): TFI の DT の中心を 4 に・OPM の M2 と C1 の入れ替え・DMP の DT2 の上限を 4 に・範囲への寄せの除去・TL を無視するエンベロープ・名前の制御文字を残す・`.y12` の AM を落とす → 全部落ちる (落ちた試験の数 1〜4)。名前の変異は最初の版 (正規表現で書いた) と、eslint の `no-control-regex` を避けて関数に書き直した版の両方で落ちる。
## 試験の結果

- Rust (`cargo test -p rag-core --lib -- song_text media_types`): 38 件通る (新しい `voice_files_are_told_by_their_layout` と、`media_types` の共有の行の確認を含む。`a_song_is_data_to_every_reader` の「song の行が 30 以上」は、4 つが共有の行になったので 26 以上に直した)。
- vitest: 新しい 4 つのファイル (sniff 9 件・読み手と fuzz 34 件・画面 4 件・ロケール 2 件) と、表に合わせて直したもの。**全体を 1 回流した**: 初回は 11 件落ちた。うち私の変更のものは 5 つ (`cssModules` = 1 つの部品が別の部品の module を読んでいた・`tokens` = 存在しない `--radius-sm`・`serverThumbnailExtensions` と `fileIconRules` = 表の行・`unusedExports` = 使われない 2 つの export) で、全部直して通る。ほかの 6 つ (`chatMount` `controlNames` `breakpoints` `cssLayers` `voxParser` `kicadPcbLayers`) は docker のビルドと同時に流したときの時間切れで、`--testTimeout 60000` か単独で通る。**残る 1 件は私のものではない**: `unusedExports` が `gmeState.ts` の `GME_FLAG` を挙げる (F8 の変更。ファイルの中でしか使っていない)。
- `tsc -p tsconfig.app.json --noEmit` と eslint (新しいファイル・変えたファイル) は 0 件。

## 見られなかったこと・次に

- **実ブラウザでの目視はしていない** (jsdom で描画の中身 — 表の行と列・エンベロープの数・一覧の切り替え・言葉のキー — までを試験した)。エンベロープの見た目と、狭い幅での表の横スクロールは利用者が見て指示する。
- `.y12` のブロックがどのオペレータかは資料が見つからず、図を描かない (表の `#1`〜`#4`)。TFM の `.tfi` と DefleMask の `.dmp` の「オペレータ 1〜4」は、説明のとおりファイルの順と読んだ (実機のファイルとの照合はしていない)。YM2151 の `.dmp` の DT の中心は、仕様に書いていないので TFM に合わせた。
- 本物の `.dmp` `.tfi` `.y12` `.opm` の実ファイルでの確認はしていない (試験のファイルは手で作った)。
- `.opm` の曲名 (`@:n 名前`) は、サーバーの検索の索引 (`song_tags`) には出していない。

