# FM 音源ビューア F2e-2: PMD の欠け (PPS・P86・PPZ8・外部音色) (2026-11-15)

方針: [fm-music-viewer-2026-11-14.md](../plan/open/fm-music-viewer-2026-11-14.md) の F2e の行 (「PMD の欠けのパッチ」)。前の段: [F2e-1](fm-music-viewer-f2e1-2026-11-14.md) (チップの比較)・[F2e-3](fm-music-viewer-f2e3-2026-11-15.md) (ymfm の核)・[F2d](fm-music-viewer-f2d-2026-11-14.md) (付属ファイル)。
**事実 (何が実際に欠けているか・出典・ライセンスの表) は研究の文書 [fm-pmd-pcm-gaps-2026-11-15.md](../research/open/fm-pmd-pcm-gaps-2026-11-15.md)。** この文書は「何を調べ、何を直し、何を決めず親に返したか」。
進捗表の ✅ は付けていません (親が付ける)。Release・タグ・push はしていません。**耳では聞いていません** (聴き取りは F13)。

## 結論 (最初に)

調べると、4 つのうち**作ったのは「欠けを正しく言う」ところまでで、PPS と P86 を鳴らすことは作っていません。止めて親に返しました** (下の「親に返したこと」)。

| 項目 | 結論 |
| --- | --- |
| **PPZ8 (`.pzi` `.pvi`)** | **済み** (欠けていない)。F2a〜F2d で付属の取得・読み込み・再生が入っている。足りなかったのは**鳴らす曲の試験**で、F2e-3 の引き継ぎも「PPZ8 を鳴らす曲を作る道具が先に要る」と書いていた。`song-builder.mjs` に PPZ8 のチャンネルを足し、自作の PZI (声が正弦波) で高さ・長さ・パン・音量・ループ・マスク・第 2 バンクを 3 つの核で確かめた。**ドライバへの変更は無い** |
| **PPS** | 欠けている (ドライバは読み飛ばす)。**鳴らす実装は作っていない** (形式と PPSDRV の動きの文書が手元に無く、写せる実装は GPL/条件不明: 親に返した)。付属の名前を出して「対応していない種類」と言うのは F2a からあった。変えていない |
| **P86 (と `#PCMFile` の PVI/PZI)** | 欠けている。**鳴らす実装は作っていない** (同上)。ただし**今は嘘をついていた**: 曲が `#PCMFile 名前.P86` と書くとドライバが名前をドットで切り、画面は「PPC `名前` が見つかりません」と言っていた (そんな PPC は存在しない)。**直した**: ラッパーが曲のメモの文字列から拡張子を読み、「`名前.P86` は対応していない種類」と言う。PPC として読み込む道は塞いだ |
| **外部音色** (音色表のない曲) | 欠けている。**音色ファイル `.FF` を読む実装は作っていない**: 曲が `.FF` の名前を持たず (メモの表が無い)、`.FF` の中身の並びも確かめられない。ただし**今は黙っていた** (FM パートが鳴らないのに何も言わなかった)。**直した**: 音色表が無く FM パートに音符のある曲は、スロット 4 (`FF`) を `unsupported` にして「FM の音色が別の音色ファイル (.FF) に頼っている」と言う |

## 変えたもの

| ファイル | 内容 |
| --- | --- |
| `apps/fm-audio/pmd/wrapper.c` | `read_pcm0_ext` (`#PCMFile`/`#PPCFile` の拡張子を、ドライバの `pmd_get_memo(0)` の文字列から読む。最初の 12 バイト・3 文字だけ・文字列の終わりを越えて読まない)・`song_wants_external_tone` (音色表が無く、FM1〜6 のどれかの先頭が `0x80` でない)・スロット 4 (`FM98_PCM_SLOT_TONE`)・スロット 0 が P86/PVI/PZI のとき `unsupported` で `fm98_pmd_load_pcm` が `UNSUPPORTED`・名前に拡張子を足す (切るのは呼び手の大きさに合わせる)。**ドライバとパッチは変えていない** (`98fmplayer-safety.patch` はそのまま)。エンジンの API の関数は増えていない (`pcm_name`・`pcm_status`・`load_pcm` が受けるスロットが 4 までになった) |
| `FmMusic/pmdCore.ts`・`companions.ts`・`FmNotices.tsx`・`engine-protocol.ts`・locales (en/ja) | スロット 4 を読む・`EXTERNAL_TONE_SLOT`・スロット 4 の文は名前を持たない固有の文 (`companion.tone`)。P86 などの文は既存の `companion.unsupported` (名前に拡張子が付く) |
| `scripts/fm-audio/pmd-test/song-builder.mjs` | `ppz` (PPZ8 の 8 チャンネルの流れ。`0xb4` はパート J の先頭に置く: **ドライバは ADPCM のパートだけがこの命令を取る**)・`text.pps` `text.ppz` (メモの表の旗 0x42・0x48)・`buildToneless` (音色表の無い曲) |
| `scripts/fm-audio/pmd-test/pmd-pcm-files.test.mjs` (**新規**) | 22 件 × 3 つの核。PPZ8・P86 の読み分け・PPS・音色ファイルの穴 |
| `scripts/fm-audio/pmd-test/golden.json`・`golden-ymfm.json` | `ppz8-mix` (FM + SSG + PPZ8 の 2 チャンネル) の hash を核ごとに足した |
| `scripts/fm-audio/pmd-test/native/fuzz.inc` | メモの名前に P86・PZI の形を足した・**音色表の無い曲** (`toneless`) を作る・スロット 0〜6 を呼ぶ・どのスロットにもランダムなファイルを渡す |
| `scripts/tests/test_fm_audio_pmd.py` | 新しい Node の試験を核ごとに流す・ラッパーの読みの形の検め 2 件 |
| `pmdEngine.test.ts`・`FmMusicViewer.test.tsx`・`fmMusicLocales.test.ts` | ページ側の試験 (P86・スロット 4 が `companions` に出る・notice の文が別) |
| `docs/fm-audio.md`・`docs/AI/research/open/fm-pmd-pcm-gaps-2026-11-15.md` | 利用者向けの節・事実の表 |

## 試験が確かめること (`pmd-pcm-files.test.mjs`)

- **PPZ8**: 正弦波の声 (周期 20 サンプル・8000 Hz) が o4C で 400 Hz ±3% で 0.2 秒、o5C で 800 Hz で 0.1 秒・バンクが無ければ無音・声 128 以降は第 2 バンク・パン (左・右・中央・無し)・音量 (4 段下で 1/4 ±10%)・ループする声が音符の長さのあいだ鳴って止まる・PVI も鳴る・マスクのビットが 1 チャンネルだけ消す・FM + SSG + PPZ8 2 チャンネルの hash を核ごとに固定。
- **`#PCMFile` の名前**: `SAMPLE`・`SAMPLE.PPC`・`sample.ppc`・`A.P8`・`A.P86X`・`A.P` は PPC (`needed`)・`SAMPLE.P86`・`sample.p86`・`SAMPLE.P86,OTHER`・`A.PVI`・`A.PZI` は `unsupported` で名前に拡張子が付く・良い PPC を渡しても `UNSUPPORTED` で、音は何も渡さなかったときと同じ・9 バイト以上の名前はドライバが名前に取らないので拡張子も作らない・PPS (スロット 3)・PPZ・PPS・PPC の 3 つの名前が 3 つのスロットに出る・名前の領域が最小 (9) のとき名前を切る。
- **音色ファイル**: 音色表の無い曲 (FM に音符) はスロット 4 が `unsupported`・名前 `FF`・4 つの既存スロットは変わらない・音色表のある曲や FM が空の曲は言わない・その曲は 1 秒鳴らしても FM は無音でトラップしない・スロット 4 にファイルを渡すと `UNSUPPORTED`・スロット 5 は `ARG`・曲が無いときは `STATE`。

## 見つけたこと

- **P86 の曲に「PPC が見つかりません」と言っていた** (上)。F2d・F2e-1 の記録には無い見落とし。
- **外部音色の曲は黙って FM が鳴らなかった** (上)。
- **ドライバは `0xb4` (PPZ8 の初期化) を ADPCM のパートだけが取る** (FM・SSG・PPZ8・リズムの表では `null` 命令)。PMD の MC がパート J の先頭に置く形と合う。`song-builder.mjs` の最初の版は A に置いて 1 時間無音のまま探した。
- **PPZ8 のパン (`0xec n`) の値は n=0 無音・1 右・2 左・3 中央**で、4 以上は 0 (無音) になる (ドライバの `pantable`)。ほかのパートの `0xec` (1 右・2 左・3 中央) と同じ数だが、`0` が無音であるところが違う。
- **`native/build.sh` は展開した上流を使い回し、パッチの版が変わっても作り直さない**。`~/.cache/fm-audio-native` に F3b のパッチが入る前の展開が残っていて、それで fuzz を流すと**直したはずの PPZ8 の 0 割り (`ppz8.c:55`) が出た** (出荷のコードのバグではない: パッチ済みの展開に替えると出ない)。今回は `FM_AUDIO_NATIVE_UP` で専用の場所に展開した。ほかの子が同じ場所を共有している (消さなかった)。親に伝える。
- fuzz の UBSan は、F3b と同じく `shift-base` (負の値の左シフト: `ppz8.c` の `(pzidata[i] - 0x80) << 8`) を外した。

## 流した fuzz (ネイティブ・ASan+UBSan・`shift-base` を外す・パッチ済みの上流)

`harness fuzz` を、構造を持つ曲 (`--structured`) で複数の種に流した: **5 種 × 900 件 = 4,500 件・エラー 0**。

| 種 | 構造の割合 | 核 | 種の曲 |
| --- | --- | --- | --- |
| 7001 | 100% | 乱数 | なし |
| 7002 | 100% | libopna | なし |
| 7003 | 80% | ymfm + ymfm の SSG | LOFI3・LOFI5 |
| 7004 | 100% | ymfm + libopna の SSG | なし |
| 7005 | 50% | 乱数 | LOFI3・LOFI5 |

この段で足した構造: メモの名前に P86・PZI・PVI の形 (`a.p86,b`・`.P86`・`A.P86X`・`ABCDEFGHIJK.P86`・`12345678.PVI`・`A.p86 ` ...)・**音色表の無い曲** (7 件に 1 件。最初のパートが 0x18 から始まり、半分は先頭が `0x80`)・スロット 0〜6 の `pcm_name` `pcm_status`・**どのスロットにもランダムなファイル** (`load_pcm`)。**「0」は穴が無い証明ではない**: この fuzz が `read_pcm0_ext` と `pcm_name` に届くことは、次の変異 M6 (`text[13]` を `text[9]` に縮める) を UBSan が **300 件のうちに** (`wrapper.c:476: index 9 out of bounds`) 見つけることで確かめた。

**最初に流した fuzz は、直したはずの穴 (`ppz8.c:55` の 0 割り) を見つけた**: 出荷のコードの穴ではなく、`native/build.sh` が使い回した `~/.cache/fm-audio-native` の展開が、F3b のパッチが入る前のものだったため (「見つけたこと」)。パッチ済みの展開 (`FM_AUDIO_NATIVE_UP`) に替えて流し直した。

## 変異試験 (穴に効くものだけ。WASM を作り直して `pmd-pcm-files.test.mjs` を流した)

| 変異 | 落ちた試験 |
| --- | --- |
| M1 `read_pcm0_ext` が拡張子を決して保存しない | 3 件 (P86 の読み分け・良い PPC を渡しても `UNSUPPORTED`・3 つの名前の表) |
| M2 `load_pcm` の「P86 の枠は PPC として読まない」を外す | 1 件 (良い PPC を渡しても `UNSUPPORTED` で、渡さないのと同じ音) |
| M3 `song_wants_external_tone` が FM の先頭が `0x80` かを見ない | 1 件 (FM が空の曲に言う) |
| M4 `pcm_name` が呼び手の領域に合わせて切らない | 1 件 (領域 9 のとき名前を切る) |
| M5 ymfm の核で `ppz8_mix` を呼ばない | ymfm・ymfm-ssg の核で **9 件** (PPZ8 の全試験。libopna の核は別の経路 (`opna_timer_mix` のコールバック) で、落ちない: 想定どおり) |
| M6 (fuzz) `pcm_name` の作業用の領域を 13 から 9 バイトに | UBSan が 300 件のうちに範囲外を見つける |

直したあと (元の `wrapper.c` に戻したあと) は、WASM を作り直して全部通る。

## 検証

- `pmd-pcm-files.test.mjs`: **22 件 × 3 つの核 (libopna・ymfm・ymfm-ssg) すべて通る** (45 回続けて流して落ちたのは 0)。`pmd-engine.test.mjs` の `loadPcm(4)` の期待を `ARG` から `UNSUPPORTED` に替え、スロット 5 を `ARG` の例にした。
- `python3 -I -m unittest discover -s scripts/tests -p "test_fm_audio*.py"`: **225 件。1 件が 1 回だけ落ちた** (`test_the_tests_of_the_files_a_song_names_and_the_ppz8_pass_on_each_core` の ymfm の核。失敗の本文は途中で切れて見られなかった)。**同じ試験は 3 回流し直して通り、Node の試験は 45 回流して 1 回も落ちなかった**。原因は特定できていない。疑ったのは、この段の試験が**終了のたびに golden のファイルを書き直していた** (`flush`。ほかの試験は `FM_AUDIO_UPDATE_GOLDEN=1` のときだけ書く) こと: 並走している別の読み手と競り合った可能性があるので、書くのを `updating` のときだけにした。**直ったかは確かめられていない**。
- ページ側: `vitest run` の `FmMusic/` の **36 ファイル・526 件が通る** (`pmdEngine.test.ts` に P86・スロット 4 の 2 件・`FmMusicViewer.test.tsx` に notice の 1 件・`fmMusicLocales.test.ts` のキーの数 89 → 90)・`src/locales` の `translationKeys.test.ts` 通る。`eslint` (変えた TS 7 ファイル) 0。`tsc -b` は下。全体の `vitest run` は流していない (依頼: 全体は 1 回・親が流す)。
- `scripts/check-code-doc-refs.py` OK。`scripts/check-doc-links.py` は 1 件の切れた参照 (`docs/native-stack-distribution.md` の `../native-stack.manifest.json`・この段の外・前から)。
- 作業の場所 (`~/fm-f2e2-scratch`・`~/fm-f2e2-up`・`~/fm-f2e2-docs`・docker の残り・写しの `node_modules` の symlink) は最後に消した。

## 親に返したこと

1. **PPS と P86 を鳴らすか。** 欠けている (上流のドライバが持たない)。手元で見つかる文書は作り方の手引きだけで、**付属ファイルのバイト列の形と、PPSDRV・P86DRV が音を作る動き**は読めていない。読める実装は **PMDDotNET (GPL-3.0・PMD の C# 移植)**・PMDWin (条件が分からない)・pmdmini-rs (AGPL-3.0)。形式のバイト列は事実だが、動きの表と補間を GPL の移植から写すと BSD-2 のドライバに GPL を混ぜる判断になるので、**ソースを読まずに止めた**。次のどれかを決めてほしい: (a) PMDDotNET を読み、その形式と動きを自前で書く (GPL を許す方針の範囲か)・(b) 作らず「対応していない」と言い続ける (今の形・PPS と P86 を使う曲は少数)・(c) 自作の PPS・P86 を作る道具だけ先に (実物のゴールデンは取れない)。**付属データの出どころ (実物の `.pps` `.p86` の権利)** も同じ判断。
2. **外部音色 `.FF` を読むか。** 曲が名前を持たないので「同じフォルダの同じ名前の `.FF`」か「利用者が選ぶ」かの設計が先に要る。形式は 26 バイトの音色 (曲の音色表と同じ) の並びと思われるが**確かめていない**。実物が無いので試験もできない。
3. `native/build.sh` の展開の使い回し (上)。ビルドの側で展開に「パッチの sha256」を印すか、親が決める。

## 見られなかったこと

- **耳での確認** (F13)。PPZ8 は正弦波の高さ・長さ・左右・音量を数値で、`ppz8-mix` を hash で固定したが、聞いてはいない。
- **実在の `.pps` `.p86` `.FF` と、それを使う実曲** (手元に無い)。実機 (PMD86・PMDPPZE・PPSDRV) との比較。
- PPZ8 の実曲 (PMD 実曲での PPZ8 の使い方の幅)。自作の最小の曲だけ。
- 実ブラウザでの画面 (P86・スロット 4 の notice の見え方)。ページ側の試験 (jsdom) だけ。
