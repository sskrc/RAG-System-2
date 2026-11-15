# FM 音源ビューア F14a: `.syx` の音色の表示と試聴 (DX7 の 6 オペレータ: msfa・DX21/TX81Z の 4 オペレータ: ymfm の OPZ) (2026-11-15)

方針: [fm-compat-preview-2026-11-15.md](../plan/open/fm-compat-preview-2026-11-15.md) の F14a (★: 信用しない入力を読む) と**利用者の決め 2 と 4**。調査: [fm-compat-preview-2026-11-15.md](../research/open/fm-compat-preview-2026-11-15.md) の §1・§2。設計: [fm-music-viewer-2026-11-14.md](../plan/open/fm-music-viewer-2026-11-14.md) の F11 の行と §4 の `.syx`。雛形: [F3](fm-music-viewer-f3-2026-11-15.md)・[F7](fm-music-viewer-f7-2026-11-15.md)。
**実装・検証まで。耳での確認は F13 (耳では聞いていない)。コミットは写し (`~/fm-f14a`) でして push していない。Release・タグは作っていない。** 進捗表の ✅ は付けていない。

## 決め

| 決め | 内容 |
| --- | --- |
| 別の WASM (`syx.wasm`・35 KB) に 2 つの合成器 | msfa (Apache-2.0。DX7 の 6 オペレータ) と ymfm の OPZ (BSD-3。YM2414: TX81Z・DX11 のチップ)。`fm98_syx_start(kind)` で選ぶ。**エンジンの `id` は `syx`** (指示の「`dx7.wasm`」は msfa だけの名前に読めるが、4 オペレータも同じ WASM に入るので正確な名前にした)。サンプルレートが合成器ごとに違う (DX7: **44,100 Hz**・OPZ: **55,930 Hz**) ので、ページの側は Worker を 2 本 (`syxDx7.worker.ts`・`syxTx81z.worker.ts`) とレジストリの行を 2 つ (`syx-dx7`・`syx-tx81z`。`kss`/`kss-mbm` と同じ形) にした: オーディオコンテキストは `ready` が言うレートで 1 つ作るため |
| DX7 のレートは 44,100 Hz | msfa のエンベロープは 64 サンプルごとに決まった量だけ進む (`env.cc`: `inc = ... << (2 + LG_N + ...)`) ので、時間が合うのは msfa の既定 (`main.cc:274` が 44,100。`android_glue.cc` はデバイスのレートを渡す) のレート。調査にある DX7 実機の 49,096 Hz で回すとエンベロープが 11% 速くなる。通知にも書いた |
| msfa は 10 モジュールだけ | `dx7note env exp2 fm_core fm_op_kernel freqlut lfo patch pitchenv sin`。`SynthUnit` (MIDI の扱い・音色のメモリ・フィルタ) は使わず、**ノートの割り当て・LFO のキーダウン・出力の変換 (`>> 4`・クリップ・`>> 9`) は `wrapper.cpp` が `synth_unit.cc` と同じに書いた** (巡回する 16 音・17 音目は鳴らさない)。`Dx7Note`・`Lfo` の初期化されないメンバ (`fb_buf_`・`randstate_`・`delaystate_`) は 0 で埋めて決定的にした (ゴールデンのため) |
| パッチ `msfa-safety.patch` (1 か所) | `Freqlut::lookup` の `y >> (MAX_LOGFREQ_INT - hibits)`: 127 番の鍵・周波数比 31・ピッチ EG を最大にすると移動量が負になる。**パッチ無しの上流で UBSan が当てる** (種 101・202・303 すべて `freqlut.cc:54: shift exponent -1 is negative`)。0 と 31 に切る |
| 4 オペレータは ymfm の OPZ を直接呼ぶ | F2e-3 の `ymfm_host.cpp` は OPNA 専用 (`ym2608`) で OPM/OPZ は無い。足さずに、`wrapper.cpp` が `ymfm::ym2414` をレジスタで直接駆動する (`ymfm_opz.h` の地図。波形・EG シフト・固定周波数・rev は隠しレジスタ)。`common/` には触れていない。**ymfm の OPZ 自身が「fine・EG shift・rev・固定周波数の仕組みは分からない」と書いている**ので、その音は近似 |
| 4 オペレータの VMEM の配置 | **TX81Z のマニュアルの表は OCR が崩れて読めなかった** (オペレータの順 OP4・OP2・OP3・OP1・アドレス 0〜72・アドレス 6 の AME/EBS/KVS までは確かめた)。バイトごとの配置は **vgm2syx (masanaohayashi・MIT。TX81Z のバルクダンプを書く変換器) の `wire_record`** から読んだ (配置は事実として書き直した。20 要素の `kLowTl` の表だけは取り入れた: 下の「ライセンスの判断が要った所」): 1 オペレータ 10 バイト (AR D1R D2R RR D1L LS・AME/EBS/KVS・OUT・CRS・RS/DET)・40 = SYNC/FB/ALG・41〜44 = LFS LFD PMD AMD・45 = PMS/AMS/LFW・46 = 移調・47 = PBR・57〜66 = 名前・67〜72 = ピッチ EG・73〜80 = オペレータごとの 2 バイト (ACED: EG シフト・固定周波数・FIXRG・波形・FINE)・81 = REV。**ACED の 2 バイトで EG シフトと波形のどちらが上位ビットかは公式の表で確かめられなかった**: vgm2syx が OP1 の 73 番目のバイトを `&15` で落とす (TX81Z のマニュアルは OP1 のシフトは「なし」と書く: ymfm の `ymfm_opz.cpp` のコメントも同じ) のを根拠に、**1 バイト目の上位 = EG シフト・2 バイト目の上位 = 波形**と読んだ。逆なら、この 2 つの欄の表示と音が入れ替わる。**DX21・DX100 の VMEM の配置は資料が無く、TX81Z のものとして読む** (画面にも書く) |
| 範囲の外・信用しない音色 | ページの読み手 (`syxVoice.ts`) が**欄ごとに範囲へ寄せて警告**する (チェックサムの不一致も警告つきで読む)。使わないビットは落とす。モジュールも**同じ範囲を検めて断る** (多層): 7 ビットの外のバイト (`ERR_FORMAT`)・表の添字や移動量になる欄 (`ERR_ARG`)。断られた音色は前の音色を置き換えない。DX7 の詰め形の使わないビットは `UnpackPatch` が欄にそのまま取るので、C 側でマスクしてから検める (構造を意識した fuzz の最初の版は、使わないビットが立った音色を全部断っていた) |
| 試聴の形 | 曲が無いので、プレイヤー (Worker・Worklet・`PlaybackAnchor`) をそのまま使い、渡すものが「バンク」、入力が鍵 (`FmPlayer.input` → `WorkerRequest` の `input` → `FmEngineCore.input`)。先読みを 0.1 秒・ブロックを 1,024 フレームに小さくし (`FmEngineCore.aheadSec`)、鍵を押してから聞こえるまでを短くした。コンピュータのキーボードによる演奏は**足していない** (ショートカットの表は keydown だけで鍵の離しが無く、外の keydown は ESLint が禁じる): 画面の鍵はポインタと、フォーカスのある鍵の Enter・Space。利用者が指示すれば足す |

## 作ったもの

| 場所 | 中身 |
| --- | --- |
| `apps/fm-audio/syx/wrapper.cpp`・`build.sh` (**新規**) | 上の WASM のラッパー。API `fm98_syx_*` 10 個。状態 8 語。`fm98_free` は `fm98_alloc` が出した 16 個のものだけ返す |
| `apps/fm-audio/patches/msfa-safety.patch`・`licenses/Apache-2.0-msfa.txt`・`licenses/MIT-vgm2syx.txt` (**新規**) | パッチとライセンスの原文 (msfa の `COPYING`・vgm2syx の `LICENSE`) |
| `apps/fm-audio/engines.json`・`notices.json`・`THIRD_PARTY_NOTICES.txt` | 上流 `vgm2syx` (コミット `ff3f5bd0…`・MIT・表 1 つだけを取った。上の「ライセンスの判断が要った所」)・上流 `msfa` (コミット `f67d41d3…`・最後のコミット 2017-09-12・リポジトリは 2023-01-27 にアーカイブ・Apache-2.0・著作権の行は各ソースの `Copyright 2012/2013 Google Inc.`: 原文は Apache の雛形なので `copyright_in_license: false`)・エンジン `syx`・`provenance` (事実だけ: 許諾を主張しない) |
| `scripts/fm-audio/syx-test/` (**新規**) | `syx-engine.test.mjs` (39 件)・`golden-syx.json`・`scenarios.mjs` (13)・`voice-builder.mjs` (自作の音色とダンプ)・`syx-client.mjs`・`golden-from-native.mjs`・`native/` (`harness.cpp`・`build.sh`: ASan+UBSan の fuzz) |
| `scripts/tests/test_fm_audio_syx.py` (**新規**) | 18 件 (エンジンの行・ライセンス・ビルドの一覧・パッチ・出どころ・ラッパーの検め・C とページの数字の一致・WASM の試験) |
| ページ (新規): `syxSniff.ts`・`syxParse.ts`・`syxVoice.ts`・`syxAlgorithms.ts`・`syxState.ts`・`syxCore.ts`・`syxView.ts`・`syxRuntime.ts`・`syxEngineView.ts`・`engines/syxDx7.worker.ts`・`engines/syxTx81z.worker.ts`・`FmVoiceViewer.tsx`+`.module.css` | 下 |
| ページ (足した): `engine-protocol.ts` (`FmInput`・`input`)・`engineCore.ts` (`aheadSec`・`input?`)・`engineSession.ts`・`fmPlayer.ts` (`input`)・`fmView.ts` (`voiceBank?`)・`fmEnvironment.ts`・`fmEngines.ts` (2 行)・`FmMusicSource.tsx` (音色の画面へ分ける)・`locales/{ja,en}` (`preview.fmVoices`) | どれも足すだけ。曲のエンジンの動作は変わらない |
| サーバー | `core/src/song_text.rs` (`looks_like_syx`・`syx_voice_names`)・`core/src/media_types.rs` (`SHARED` に `syx`)・`src/common/song_tags.rs` (名前をメモに)・`metadata_extractor.rs` の試験 |
| 試験 (ページ) | `syxSniff` `syxParse` `syxCore` `FmVoiceViewer` `syxSource` `fmVoicesLocales` (新規)・`fmEngines` `registry` `fmSongRows` (行の追加に合わせて直した) |
| `scripts/fm-audio/source-probe.mjs` | 節 `syx` (実ブラウザ) |
| `docs/fm-audio.md`・設計 §4・F11 と F14a の行 | 「SysEx の音色エンジン」の節。設計 §4 の `F0 43 00 09` の訂正 |

## `.syx` の読み方 (`syxParse.ts`)

ファイルは SysEx のメッセージ (`F0 … F7`) の列で、メッセージの間に何かが挟まっていてもよい。メッセージごとにヘッダと長さで読む (ファイルが言う長さは使わない):

| 形式 | ヘッダ | 全体 |
| --- | --- | --- |
| `09` DX7 の 32 音色 | `F0 43 0n 09 20 00` + 4096 + チェックサム + `F7` | 4104 |
| `00` DX7 の 1 音色 | `F0 43 0n 00 01 1B` + 155 (展開形) + チェックサム + `F7` | 163 |
| `04` 4 オペレータの 32 音色 | `F0 43 0n 04 20 00` (TX81Z のマニュアルは `10 00` とも) + 4096 + チェックサム + `F7` | 4104 |

`n` (チャンネル) は**任意**、上位 4 ビットは 0 (1 は音色のパラメータ変更・2 はダンプの要求)。チェックサムは `(-sum) & 0x7f` (データだけ)。**チェックサムの不一致は警告つきで読む**・長さの違い・途中で切れたもの・状態バイトが途中に入ったもの・ダンプでない形式・最初の機種と別の機種のメッセージは読まずに理由を言う。上限は定数: 64 メッセージ・2,048 音色・ファイル 256 KiB・1 メッセージ 4,104 バイト (これを越えるものは終わりまで読み飛ばす: ファイルの全体を 1 回なめる)。名前は印字できる ASCII だけ、ほかは空白・末尾の空白は落とす。

## 試験・検証

- **ゴールデン**: ネイティブのビルド (同じ `wrapper.cpp`・パッチ済みの msfa・ymfm の OPZ を g++ で。`-fwrapv`) の PCM の sha256 を `golden-syx.json` に持ち、**WASM の PCM が 13 の場面 (DX7 8・TX81Z 5) で 1 バイトも違わない** (和音・離鍵・音色の切り替え・LFO・固定周波数・鍵の端・17 音目・巡回したスロットの再利用)。ゴールデンはネイティブが作り、WASM が作ることはない。msfa の表を埋める `sin`/`exp2`/`pow` が WASM (musl) とネイティブ (glibc) で最後の桁が違えばここで落ちるはずで、**差は 0**。
- **Node の試験** (`syx-engine.test.mjs`・39 件): 輸出の一覧 (`malloc`・`free` を出さない)・レイアウト・レート・ゴールデン・同じ呼び出しが同じバイト・音の高さ (440 Hz・220 Hz・880 Hz・261.63 Hz。ゼロ交差)・無音→鍵→減衰・ベロシティ・状態の語・音色を替えると鍵が離れる・移調・音色と呼び出しの断り (大きさ・最上位ビット・範囲・鍵・render・`alloc`/`free`)。
- **fuzz** (ネイティブ・ASan+UBSan・`shift-base` だけ外す・`-fno-sanitize-recover`): 構造を意識した音色 (各欄が 0・最大・最大+1・127・中央・最大-1・乱数のどれか。4 本に 3 本は全欄が範囲の中・1 本は 3% の欄が範囲の外・16 本に 1 本は最上位ビット) と鍵 (127・0・乱数)・範囲外の呼び出しを毎回混ぜる。**DX7 の種 101・202・303・606・707・808、OPZ の種 101・202・303・606・707・808 を各 900 件: エラー 0・UBSan 0** (DX7 は約 650 件・OPZ は約 690 件が読まれ、残りは断られる)。**パッチ無しの msfa は種 101・202・303 のすべてで UBSan が `freqlut.cc:54` を指す**。乱数の 128 バイトは必ず断られる (別に 2 種で確かめた: 受理 0・断り 900)。**fuzz の「0」は件数の下限で、穴が無い証明ではない。**
- **ページの fuzz** (`syxParse.test.ts`): 良いダンプから**構造のどの部分でも**壊す (状態バイト・先頭の 6 バイト・切り詰め・挿入・削除・チェックサム・繰り返し) 900 件を 4 つの種・各欄を効く値に置いた音色 900 件を 3 つの種で。どの結果も不変条件 (128 バイト・各バイトが 7 ビット・名前が印字できる・読み直して警告が出ない・同じバイト) を守る。`syxCore.test.ts` は**読み手が受けたバンクは必ずエンジンが受ける**ことを、音色を欄ごとに壊した 800 件のバンクを 6 つの種 (DX7 と OPZ の各 3) で、本物の WASM に流して確かめる。
- **変異** (WASM の 6 件・ページの 7 件。1 つずつ入れて試験を流し、戻した):

  | 変異 | 結果 |
  | --- | --- |
  | M1 DX7 のアルゴリズムの上限を 31 → 32 | 落ちる (範囲の試験) |
  | M2 OPZ の RR の上限を 15 → 16 | 落ちる |
  | M3 鍵の基準 (61) を 60 に | 落ちる (OPZ のゴールデン 4 件・440 Hz の試験ほか 7 件) |
  | M4 `Dx7Note` のゼロ埋めを外す | **最初は生き残った** (帰還の無いアルゴリズムの場面だったので、フィードバックのメモリが効かなかった)。**帰還の効く音色で、16 音を離して同じスロットを使い直す場面 `dx7-slot-reuse` を足したら落ちる** |
  | M5 音色の切り替えで鳴っている音を離さない | 落ちる (`dx7-voice-switch` と「新しい音色は鳴っている音を離す」) |
  | M6 ベロシティの減衰の式 (`>> 4` → `>> 5`) | 落ちる (OPZ のゴールデン) |
  | T1 チェックサムの符号 | 6 件落ちる |
  | T2 範囲への切り詰めを外す | 11 件落ちる |
  | T3 使わないビットを落とさない | 落ちる (1 件。DX7 のゴールデンは C 側のマスクでも守られる) |
  | T4 上位 4 ビットの検めを外す (パラメータ変更を読む) | **最初は生き残った** → 「パラメータ変更・要求を読まない」の試験を足したら落ちる |
  | T5 `10 00` の長さを受けない | 落ちる |
  | T6 メッセージの上限 | 落ちる |
  | T7 sniff の上位 4 ビットの検め | 落ちる |

- **サーバー (Rust)**: `rag-core` の `song_text`・`media_types` の試験が通る (24 件。足したのは `song_text` に 3 件: ヘッダ・名前・fuzz (切り詰め・乱数 6,000・変更 8,000)、`media_types` の `syx` の行)。`fs` の `song_tags` に 2 件 (名前がメモになる・fuzz 4,000)。`cargo test -p rag-core --lib -- song_text media_types` は 24 件・`cargo test -p fs --lib -- song_tags metadata_extractor media_types song_text rag_index_worker` は 72 件が通る (`song_tags` のテストは最初の版で名前の数を 1 つ数え違えて落ち、直した)。`cargo clippy -p rag-core -p fs --all-targets --locked -- -D warnings` は警告 0。**cargo の全件 (`--workspace`) は流していない**。
- **ページ**: **全体の vitest を流した** (`--configLoader runner`)。**最初の全体の流しは 12 件落ちた**: 自分の変更によるものが 9 つの試験の 10 件 (`unusedExports` (使われない export 3 つ)・`cssModules` (`.white` `.black` が 2 つの規則・`:hover`・独自の `@media (max-width: 640px)`)・`styleConventions` (`.vw-kv` が言う `gap` を言い直した)・`tokens` (`--bg-surface` と、インラインで書いた `--key-at` `--white-keys`)・`viewerColors`/`palette` (CSS の `#fff` `#333` の予備値)・`serverThumbnailExtensions` (SHARED の行に `syx`)・`fmEngines` の 2 件 (行の一覧と「拡張子が 2 つの行に無い」: `syx` を 2 つの行が共有する。**共有の拡張子は、各行が sniff を持ち、重なりが `syx` の 2 行だけのときに限り複数の行に許す**形に直した))、負荷の時間切れが `voxParser` の 1 件。直して流し直した全体は **305 ファイル・2,684 件が通り、落ちたのは時間の試験 2 件 (`cssLayers`・`kicadPcbLayers`: clippy と並べて流したため。単独では通る)**。そのあとに CSS の鍵の色 (`--on-media-text`・`--media-ground`) を直して `src/__tests__/style` と `FmMusic` を流し直した (`breakpoints` の時間切れ 1 件だけが負荷で落ち、単独では通る)。足したページの試験: `syxSniff` 3・`syxParse` 24・`syxCore` 13 (本物の WASM)・`FmVoiceViewer` 18・`syxSource` 3・`fmVoicesLocales` 2。`tsc -p tsconfig.app.json` と `eslint` (FmMusic・触った試験) はエラー 0。**共有の試験を 6 つ直した** (`fmEngines`・`registry`・`fmSongRows`・`serverThumbnailExtensions`: 行が増えた分の一覧と、共有の拡張子の規則)
- **実ブラウザ** (`source-probe.mjs` の節 `syx`・secure と plain): **15/15 (secure) と 15/15 (plain)**: DX7 の銀行が音色の画面で開き (32 の名前・6 つのオペレータの表・鍵盤)・エンジンへ渡るバイトがファイルのままの 4104・押す前は鍵も音も無い・C2 の押下がノート 48 の `note-on`・離すと `note-off`・**押している間にエンジンが音を作り (ピーク 4096)・離すと 0 に戻る**・5 番目の音色の選択がエンジンに届く・4 オペレータの銀行も開き (図と鍵盤・A2 がノート 57・ピーク 8176)・音色の無いダンプは「読める音色がありません」・`.syx` のテキストは音色の画面にならない。plain (HTTP: 音の出ない走り) でもブロックは作られ、画面はその旨を言う。**実ブラウザの AudioWorklet に音が流れたことは、プレイヤーの骨組み (`player-probe`) が測るもので、この節はエンジンの出すブロックのピークまで** (スピーカーから出る音は聞いていない)。最初の版は `location.reload()` で別のファイルを開いて、コンソールに「共有の取得 404」が出た (`mdx` の節と同じく 1 ファイル 1 ページにして直した)
- `fm_audio.py check`・`fm_audio.py notices` の生成物 OK (部分ビルドの束 `syx` だけ)。`python3 -I -m unittest discover -s scripts/tests`: **347 件 OK (skip 37。束を持たないときの値)**。束が `syx` だけの写しでは `test_fm_audio.RealEngines`・`test_fm_audio_rhythm.TheBuiltBundle` が落ちる (他のエンジンの束が無いため。前の段と同じ)。

## 見つけた穴 (fuzz・試験が見つけた)

1. **msfa の `Freqlut::lookup` の負の移動量** (上。UBSan・パッチで塞いだ)。
2. **DX7 の詰め形の使わないビット**: `UnpackPatch` は使わないビットまで欄に取る (`fcoarse_mode >> 1`・`kvs_ams >> 2`・`oks_fb >> 3`)。そのまま検めると、使わないビットが立った音色が全部「範囲外」で断られ、**ページが読めた音色をエンジンが断る**ことになる (Worker が落ちる)。C 側でマスクし、ページ側も同じビットを落とす。
3. 4 オペレータの左右: ymfm の OPZ は `ch_output_0` が `0x30` のビット 0 (mono) で、**ビット 0 を立てないと左が無音** (右だけ鳴る)。最初の WASM は 440 Hz が右にだけあった。

## ライセンスの判断が要った所

**止めて親に返すものは無かった。** msfa は Apache-2.0 (原文は `COPYING`・各ソースの先頭に表記) で、決めの範囲。事実だけを通知に書いた (許諾を主張しない・作者には連絡していない): リポジトリがアーカイブ・最後のコミット・44,100 Hz で回すこと・実機と音を比べていないこと。**vgm2syx (MIT・LICENSE の著作権の行は Masanao Takeuchi) からは 2 つを取った**: (1) **`kLowTl` (TX81Z の出力レベル 0〜19 の TL の表・20 要素) は vgm2syx.py の `LOW_TL` の表そのまま** (ファームウェアの値で仕様から導けない)。上流の行 (`vgm2syx`・コミット `ff3f5bd0…`)・原文 `licenses/MIT-vgm2syx.txt`・`notices.json`/`THIRD_PARTY_NOTICES.txt` の `provenance`・`wrapper.cpp` のコメントに、そう書いた (事実だけ・許諾を主張しない・作者には連絡していない)。エンジンの `license_expression` は `Apache-2.0 AND BSD-3-Clause AND MIT`。(2) 4 オペレータの VMEM のバイトの並びは `wire_record` を読んで事実として書き直した (コードは取り入れていない)。周波数比の表 `kRatio` は**取り入れず、チップの倍数と第 2 デチューンの比から計算する** (下の「レビューでの直し」)。TX81Z のマニュアルの表そのものは写していない。

## レビューでの直し (中 1・低 4・nit)

1. **出どころ (中)**: `wrapper.cpp` の `kRatio[64]` と `kLowTl[20]` が vgm2syx の `RATIOS`・`LOW_TL` と同一で、記録の「表を取り込んでいない」と食い違っていた。**`kRatio` は計算に替えた**: 組の周波数比 = 倍数 (0 は 0.5) × 第 2 デチューンの比 (OPM のマニュアルの 1・1.41・1.57・1.73) を整数 (半分の百分の一) で持ち、64 組を低い順に挿入ソートする (`build_ratios`)。**置き換える前に、計算が今の 64 要素と同じ並びになることを確かめた**: 最初は 1.41・1.57 を `2^(cents/1200)` (600・781・950 セント) で計算して 2 か所 (38 と 41: 9×1.570 = 14.13 と 10×1.414 = 14.14) が入れ替わり、**表の 2 桁の比 (1.41・1.57・1.73) で整数にしたら 64 全部が一致した**。ネイティブの `harness ratio` が出す並びを、旧い表と突き合わせて一致を確かめ、ゴールデン (`golden-syx.json`) は 1 バイトも変わらない。**試験**: Node の「64 個すべてが音の高さの順で、それぞれ倍数 × 第 2 デチューンの比の音 (A2 の 220 Hz・3%)」。Python の「表のリテラルが無い・先に作る」。**`kLowTl` は取り入れた事実を認めた** (上)。
2. **音色の一覧が `ready` の前でも選べた**: 一覧のボタンを `ready` まで無効にした。加えて、画面が選んだ番号を、バンクが読み直されて `info` が変わった時に Worker へ送り直す (読み直したエンジンは 1 番目の音色から始まる)。試験 2 件 (一覧は待つ・読み直しで送り直す)。
3. **鳴りっぱなし**: window の `blur`・`pagehide`・`visibilitychange` (隠れたとき) と、`ready` でなくなったとき (押している指の下で鍵が無効になる) に、押している鍵を全部離して `all-off` を送る。`player.play()` の reject を捕まえた。試験 5 件。**`play()` の `.catch` を外す変異は、vitest が未処理の reject を誤りにするので落ちる**。ほか 4 つの変異 (一覧の無効・`pagehide`・`ready` での解放・送り直し) も落ちる。
4. **サーバーの `syx_voice_names`**: 先頭のメッセージの終わりを越えて読んでいた。**ページの `parseSyx` と同じ規則**にした: 長さが 4104 (バンク) か 163 (DX7 の 1 音色) で、`F7` で閉じ、間に最上位ビットの立ったバイトが無いときだけ名前を取る (チェックサムは見ない: ページと同じ)。試験: 切れたもの・1 バイト長いもの・閉じないもの・状態バイトが途中にあるものは無し・合わないチェックサムは読む・後ろに続く 2 つ目のメッセージは見ない。`song_tags` の fuzz は 7 ビットの bytes と `F7` で、名前に届く件数 500 超を見る (最初の fuzz は最上位ビットの立ったバイトばかりで、名前に届かなかった)。
**直したあとの検証**: Node 39 件・Python (`test_fm_audio_syx.py`) 18 件・`cargo test` (`rag-core` 24・`fs` の該当 72)・clippy 警告 0・`tsc`/`eslint` エラー 0・**全体の vitest は 305 ファイル・2,692 件が通り、落ちたのは時間の試験 1 件 (`kicadPcbLayers`。単独では 2 回とも通る)**。`python3 -I -m unittest discover` は 350 件で、落ちるのは部分束によるいつもの 2 件だけ。ESLint の `react-hooks/refs`・`set-state-in-effect` が最初の直しに出て、`useEventCallback` と「描画中の補正」に直した。

5. `syxCore.ts` 冒頭のコメント「freed on every path」を事実に (確保は Worker の寿命と同じ・`fm98_free` を呼ぶ所は無い)。記録の「`android_glue.cc` が 44,100」を直した (`main.cc:274` だけ)。

## 見られなかったこと

- **耳での確認** (F13): DX7 の音が msfa の自己評価どおり実機に近いか・OPZ の近似 (固定周波数・EG シフト・ベロシティ・LFO の遅れの省き方) が聞いて許せるか。**実機の音色のファイルは 1 つも見ていない** (この機械に無い): 読み手は自作の音色とダンプ (`voice-builder.mjs`) でしか動かしていない。DX7 の配置は 1993 年の投稿の写しと msfa の `UnpackPatch` で確かめたが、**4 オペレータの配置は vgm2syx から読んだもので、実機のダンプと突き合わせていない** (特に ACED の 2 バイトの上位ビットの割り当て・DX21/DX100 の VMEM)。
- 実機の DX7 の 1 音色のダンプ (155 バイト) で、パラメータ 155 (オペレータのオン・オフ) は入らない (調査どおり)。
- コンピュータのキーボードによる演奏・ピッチベンド・サステイン・ベロシティの入力 (固定 100)・同時に押す音の数の表示。
- サイドバーのメタデータに音色名を出す画面 (F12 と同じく画面側は未着手)。
- 4,104 バイトを越えるメッセージ・64 を越えるメッセージが実在するかは見ていない (上限は一般の `.syx` の大きさ (TX81Z・DX7 の 1〜数バンク) から取った)。
- 大きい `.syx` (256 KiB 超) は、サーバーでは `Song` (先頭の 6 バイトだけで決める) で、ページは「範囲外」と言う。

## 親に聞きたいこと

- ACED の 2 バイトの上位ビットの割り当て (EG シフトと波形) と、DX21/DX100 の VMEM を、実物のダンプで確かめる手段 (利用者が持つ `.syx`) があるか。
- コンピュータのキーボードで鍵盤を弾けるようにするか (ショートカットの表に keyup が要る)。
