# FM 音源ビューア F3: FMP のエンジン (`fmp`・`.opi` `.ovi` `.ozi` `.m26` `.m86`) (2026-11-15)

方針: [fm-music-viewer-2026-11-14.md](../plan/open/fm-music-viewer-2026-11-14.md) の F3 (★: 信用しない曲を読むエンジン)。前の段: [F2a](fm-music-viewer-f2a-2026-11-14.md) (PMD のラッパー)・[F2d](fm-music-viewer-f2d-2026-11-14.md) (レジストリ)・[F2e-3](fm-music-viewer-f2e3-2026-11-15.md) (ymfm の核)・[F4](fm-music-viewer-f4-2026-11-14.md) (リズムの代替サンプル)。
**実装・検証まで。コミットは親の指示を待つ (読むだけのレビュー役が先に見る)。Release・タグは作っていない。共有の束 (`apps/frontend-web/public/libs/fm-audio/`・`apps/fm-audio/sources/`) は、`~/f3-work/` で作ってから差のあるファイルを 1 つずつ上書きして更新した。**

## 決め: 別の WASM (`fmp.wasm`)

PMD と FMP は同じ 98fmplayer・同じライセンスなので、PMD の `pmd.wasm` に束ねる案も評価した。**別にした** (`fmp.wasm` 133,842 バイト。PMD は 170,496)。

| | 束ねる | 別にする (採った) |
| --- | --- | --- |
| バイト | 重複なし (+約 45 KB) | libopna と ymfm のコードが両方に入る (ソースは重複しない) |
| 開くときに読む量 | PMD の曲も FMP のドライバを読む | 開く形式の WASM だけ |
| PMD のラッパー | 静的な状態・`make_sound`・`measure`・`state` の全部がドライバの種類で分かれる (F2e-3 までのゴールデンが守る形を作り直す) | 共有の部分だけを `common/` に出した (PMD のゴールデンは変わらない) |
| Worker | 1 つの Worker にどちらのドライバかを渡す口が要る | 形式ごとの `*.worker.ts` のまま (設計 §3) |
| 不具合の及ぶ範囲 | 片方のドライバの不具合が束の中の両方に | 別のモジュール |

理由は、完成品として読むと (a) 曲を開くたびに要る量が小さい・(b) PMD の動作を 1 バイトも変えずに済む・(c) 設計の「系統ごとに 1 ファイル」(98fmplayer の PMD/FMP はライセンスが同じなので、混ざりの閉じ込めは理由にならない) が、WASM の 45 KB の重複より重いから。

## 作ったもの

| 場所 | 中身 |
| --- | --- |
| `apps/fm-audio/fmp/wrapper.c`・`build.sh` (**新規**) | FMP のラッパー (C の API は PMD と同じ形で `fm98_fmp_*`)。曲の読み込み・PVI/PZI・PCM・skip・状態・曲の長さ・テキスト・音色 (FM 25 バイト・SSG 6 バイト)・核の選び・リズム ROM・マスク |
| `apps/fm-audio/common/` (**新規**) | `ymfm_host.{h,cpp}` (`pmd/` から移した) と `fm98_common.{h,c}` (バッファ・状態の並び・音色の記録と `fm98_tone_string`: PMD のラッパーから出した。**PMD の PCM と答えは変わらない**: 下) |
| `apps/fm-audio/patches/98fmplayer-fmp-safety.patch` (**新規**) | `fmdriver_fmp.c` だけ。1 tick の読みの上限 2048・読んだ総数・ループの命令が曲に書く添字の 16 ビット化・リズムの 7 つ目と 8 つ目の命令 |
| `apps/fm-audio/engines.json`・`notices.json`・`THIRD_PARTY_NOTICES.txt` | `fmp` の行 (上流は PMD と同じ・`shared_dirs: ["common"]`・エンジンの `provenance`)・98fmplayer のパッチが 2 つ・上流の `provenance_engines: ["pmd"]`・サンプルの `used_by` に `fmp` |
| `scripts/fm-audio/fm_audio.py` | `shared_dirs` (入力の digest・ソースの束・検査)・エンジンの `provenance` とその描き出し・上流の `provenance_engines` |
| `scripts/fm-audio/fmp-test/` (**新規**) | `fmp-engine.test.mjs` (37 件・3 つの核)・`song-builder.mjs` (FMP の曲を作る)・`fmp-client.mjs`・ゴールデン `golden-fmp.json`・`golden-fmp-ymfm.json`・`native/` (ASan+UBSan の fuzz) |
| `scripts/fm-audio/pmd-test/pmd-client.mjs`・`native/build.sh` | クライアントを `fm98_<driver>_*` で引く形に (FMP が継ぐ)・ネイティブのビルドが両方のパッチを当て `common/` を足す |
| `scripts/tests/test_fm_audio_fmp.py` (**新規**)・`test_fm_audio_pmd.py`・`test_fm_audio_ymfm_glue.py` | 22 件 (エンジンの行・共有・パッチ・出どころ・ラッパーの検め・Node の試験を核ごとに)。PMD の 2 つは `common/` の移動に合わせた |
| ページ: `fmEngines.ts` (`fmp` の行)・`fmpView.ts`・`fmpEngineView.ts`・`fmpRuntime.ts`・`fmEnvironment.ts`・`engines/fmp.worker.ts`・`pmdCore.ts`・`fmRuntime.ts`・`aboutNotices.ts`・`FmAbout.tsx` | 下 |
| 試験 (ページ) | `fmpView.test.ts`・`fmpEngine.test.ts` (本物の WASM を `PmdCore`+`EngineSession` で)・`fmEngines`・`aboutNotices`・`FmAbout`・`fmRuntime`・`registry` |
| `scripts/fm-audio/source-probe.mjs` | 節 `fmp` (実ブラウザで FMP の曲を開く) |
| `docs/fm-audio.md`・設計の F3 の行 | 「FMP エンジン」の節・「上流を足す」に `shared_dirs`/`provenance`・F3 は「実装済み・コミット待ち」 (✅ は付けていない) |

## FMP の形式の読み方 (98fmplayer の `fmp_load` のとおり)

先頭 2 バイトが「FMC」か「ELF」(PLAY6) の印のブロックの場所。版で形式が 3 つ (≤0x29 は FM3+SSG3・≤0x49 は FM6+SSG3+リズム+ADPCM・≤0x69 は FM3 の拡張 3 つも) と PLAY6 に分かれ、ヘッダにパートのアドレスとループのアドレス・小節 (`bar`)・フラグ・ADPCM の音色表・FM の音色表の始まりがある。FM の音色は 25 バイト (PMD の音色表の 26 バイトから番号を引いた並びと同じ)・SSG は 6 バイト (開始レベル AR DR SL SR RR)・曲名は印の後ろの 3 行・PCM の名前は印の 0x12 バイト前 (PPZ8 の PVI、ADPCM の PVI)。**音色表の長さは曲に無い**ので、次のブロックの手前までを数える (実在の曲 2 つだけで確かめた。コンパイラの違う曲は未確認)。曲の 3 行の `ESC [ …` と `ESC !` は取り除いて返す。

## PMD との差

- **ドライバが違う所**: 割り込み 1 回で 1 tick (PMD は status が真の間回る) ので、`measure` は呼び出しの回数を数える。全パートが終わった曲は、ドライバが次の tick まで `playing` を下ろさず `loop_cnt` を 255 にするので、`measure` は `status.stopped` で「終わった」と答える (試験が見つけた: 最初は「ループに達した」と答えていた)。
- **付属**: スロット 0 = ADPCM の PVI (`fmp_adpcm_load` が RAM へそのまま書く)・スロット 1 = PPZ8 のバンク (98fmplayer のプレイヤーは PVI だけ。エンジンは PZI も取る)。名前の行き先は PCM 名の位置で決まり、曲に名前が無ければ `NONE`。
- **ページ**: チャンネルの並びは PMD と同じ (FMP も FM6・FM3 の拡張 3・SSG3・リズム・ADPCM・PPZ8 8: PDZF が SSG と FM3 の拡張を PPZ8 で鳴らす)。テキストは 3 行のコメントを題 + メモ (作曲者の欄は作らない)。テンポは `null` (FMP の語は timer B の値だけ)。SSG のエンベロープは新しい形 (開始レベルは `al`)。**画面のコード (F2c) は変えていない。**
- **共有できた所**: 状態の並び (ページの読み手 `pmdState.ts` が 1 つ)・`pmdView.ts` の `decodePmdFrame`・チャンネル・マスク・音色・`PmdCore` (ドライバの名前を作るときに受ける)。

## 安全の検め (★)

PMD のエンジンの検め (ポインタは `fm98_alloc` のバッファの中だけ・大きさと上限・64 KiB と零の尾のバッファ・1 回の呼び出しの上限・`measure` の上限・作業量の打ち切り `FM98_ERR_STALLED`) を全部入れた。FMP の駆動に固有の穴をパッチで塞いだ:

1. **tick の中の無限の跳び** (ループの先が音符の無いコマンド・データの終わり): 1 tick が読むバイトの上限 **2048** (PMD の 1024 より大きい: FMP は曲が timer B を 16 フレームごとまで速くできる。PMD は 96 フレーム以上)。使い切ったパートは終わる。許しは基本 32768 + 1 フレームあたり **8** (タイマーが 240 フレーム以下の速さのときだけ上限より先に当たる)。
2. **ループの命令 (`0x64` `0x65`) の添字**: ポインタが 16 ビットで回り込むと、添字が負の int になってデータの手前に書いた。書く添字を 16 ビットにした (上流で ASan にも UBSan にも見えない: 構造体の中)。**`0x65` が飛び先を読む添字 (`current_ptr + ptr_diff - 4`) は、最初の版では直っていなかった** (レビューが見つけた。下の「レビューでの直し」)。
3. **リズムのパートの 7 つ目・8 つ目のドラムの命令** (`cmd & 7` で 6 つの表の外): 何も書かない。**パッチ無しの上流に fuzz を流すと UBSan が `index 7 out of bounds for type 'uint8_t [6]'` を出した** (300 件)。

## ゴールデン・試験・fuzz

- **ゴールデン**: **libopna の核は、参照の実装 (w-dee/98fmplayer-webasm・コミット `b6a7025a`) の `CC0-FMP-55467-s16-5s.wav` と `CC0-PLAY6-55467-s16-5s.wav` の PCM と 1 バイトも違わない** (sha256 `bddb30d1…a8779`。2 つは同じ音: FMP と PLAY6 の入れ物が同じ事象の列に着く)。ymfm の核 (ハイブリッドと ymfm の SSG) は `golden-fmp-ymfm.json`。
- **Node の試験** (`fmp-engine.test.mjs`・37 件を `libopna` `ymfm` `ymfm-ssg` で): API の輸出の一覧・層の並び・曲 (CC0 の 2 つの読み・自作の 3 つの形式と PLAY6・音色の値・SSG の音色・名前・テキストの ANSI・FM1 のミュート・測りの長さと描いた長さの一致・終わる曲・シーク・同じ曲が同じバイト・拒否 (他の形式・壊れたヘッダ・大きさ・ポインタ・順序)・核の選び・付属 (PVI の ADPCM が鳴る・PVI/PZI のバンク・失敗した読みが前のバンクを変えない)・リズム (ROM が無ければ無音)・悪意のある曲 (跳び・データの終わり・作業量の打ち切り・測り・リズムの 7・8 つ目・64 KiB の端)。PMD の Node の試験 (pmd-core 31・pmd-engine 51・rhythm-rom 40) は 3 つの核で通る (PMD の PCM のゴールデンも)。
- **変異 11 件** (FMP のラッパーとパッチ。1 つの docker で作って Node の試験を流す): 曲の読みのポインタの検めを外す・作業量の許しを無限に・測りの「止まった」を外す・tick の予算を使い切らせない (固まる: 試験が殺される)・予算を更新しない・テキストの cap・PCM 名の cap (9 バイト)・PCM の出力の 4 バイト境界・PCM を作ってから付属を読ませる・失敗した PPZ の読みを戻さない・曲を読んだまま核を変える。**最初は 2 件が生き残り** (作業量の許しの試験が速い timer の曲で、ホストの FIFO が先に切っていた・失敗した PPZ の読みの試験が、ヘッダを見て断る道しか通らなかった) 試験を足して全部落ちるようにした。**書く添字の 16 ビット化 (上の 2 の前半) は、変異の試験が無い** (構造体の中の添字で、ASan にも UBSan にも見えず、Node からは見えない)。読む添字は、下のレビューでの直しで試験を足した。
- **fuzz** (ネイティブ・ASan+UBSan・`shift-base` だけ外す・PMD の `native/` と同じ作り): FMP の 4 つのヘッダの曲を作って壊す (切り詰め・ヘッダ・巨大なオフセット・64 KiB の端・尾・ループの先が何もない所)・呼び出しの大きさと向きの誤り・曲の途中の核の変更。**種 101・202 を各 1000 件: 曲が 804・797 件読め、エラー 0・ハング 0**。パッチ無しの上流では UBSan が上のとおり当たる。
- **同じバイト**: `build.sh` を 2 回流して、束 (`fmp.wasm` ほか 19 ファイル) とソースの束が 1 バイトも違わないことを確かめた。**PMD の WASM は `common/` に出したためバイトが変わった** (170,496 バイトのまま。ゴールデンは同じ)。

## レビューでの直し

読むだけのレビュー (重大・中なし) が、低 1 件を見つけた: **`fmp_cmd65_loopend` の飛び先の読み**。`fmp->data[part->current_ptr+ptr_diff-4]` は int のままで、直前の `>= datalen` の検めは負を弾かない。`0x65` が曲の先頭 (オフセット 0) で距離が 0 だと、`current_ptr` が 3・添字が -1 になり、`data[-1]` (曲の前の構造体の中) を読んだ。WASM のメモリの外には出ず、構造体の内側なので ASan にも出ない。

- **直し**: 飛び先を `const int target` に取り、`target < 0 || target >= datalen` なら、データの終わりを越えたときと同じにパートを終わらせる (`current_ptr = 0xffff`)。PMD のドライバに同じ形は無い (PMD は `datalen >= ptr + 1` の形で、`uint16_t` の足し算)。
- **試験** (`fmp-engine.test.mjs`): 曲の先頭に `0x65` を置いた曲 (パートの開始が 0・印の場所の下位バイトが 0x65・距離が 0)。パートが終わる (無音・FM1 は鳴っていない)・`measure` が「終わった」と答える・同じバイトの 2 回目が同じ音と状態。**直す前の WASM では落ちる** (パートが先頭から 3 バイト目以降を音符として読み続ける)。`data[-1]` の値を変えて結果が変わらないことを確かめる試験 (曲の前の領域を書き換える作業用ビルド) は作っていない: 直した後はそこを決めに使わないので、上の試験で足りると判断した。
- **同じ fuzz で別の穴を見つけた** (レビューの後、新しい種 303 を流して UBSan が当てた): `fmp_work_status_update` が、PDZF の「モード」を持つ FM1〜FM6 (`ppz8_ch` が 0) の PPZ8 の状態を、`channel[-1]` と ADPCM のトラックに書いていた (`7c 04 ff` を FM1 に置き、曲のテキストの 4 行目に 1 バイト置くと PDZF が入る)。`ppz8_ch` を持つパート (SSG・FM3 の拡張) だけが PPZ8 のトラックを持つようにした。**試験**: その曲を作り、FM1 が鳴り、ADPCM のトラックが「鳴っている」にならず、FM1 が PDZF の表示にならない。**直す前の WASM では落ちる**。
- **もう 1 つ、0 での割り算** (種 404 の fuzz が UBSan で当てた): LFO のランダム波 (波形 6) が `(rand*depth_cnt) % rate` を取り、`rate` は曲の数で、0 だと**WASM の整数の割り算の trap** (モジュールが終わる)。ネイティブの UBSan にしか見えない (Node の fuzz では trap は「止まる」だけ)。0 の余りは 0 とした。**試験**: ランダム波・rate 0 の LFO を置いた曲が鳴り続ける (直す前の WASM は例外を投げて落ちる)。
- **WASM** (`fmp.wasm` だけ変わった): `dee2d049…` → 最終 **`7e03341d8897e0fa330b78f2269b3818a16e098e5dbc8007b1382be4b300e56e`** (途中に 2 つの版があった: 添字・PPZ8 のトラックの直し)。`pmd.wasm`・`pmd.mjs`・`fmp.mjs` は 1 バイトも変わらない。`bundle.json` の入力の digest は、98fmplayer のパッチが入力なので、**`fmp` と `pmd` の両方が変わる** (pmd は 0e40965f… → 77da6457…、fmp は 0185c2ce… → 59b4ac2e…。pmd のバイトは同じで、入力の記録だけ)。ゴールデン (`golden-fmp.json`・`golden-fmp-ymfm.json`・PMD のゴールデン) は 1 バイトも変えていない。`build.sh` を 2 回流して束とソースの束が同じバイトであることを確かめた。
- **fuzz をもう一度** (各 800 件・ASan+UBSan): 最終のパッチで種 **404・606・707・808 はエラー 0・ハング 0** (読めた曲は 617〜668 件)。種 303・505 は、割り算の直しの前のパッチで 0。**種 303 と 404 が上の 2 つの穴を当てた**: 最初の 2000 件 (種 101・202) では出なかった穴が、種を変えると出る。fuzz の「エラー 0」は、流した件数の下限で、穴が無い証明ではない。

## ライセンスの表示

`engines.json` の `fmp` の行の `provenance` (日本語と英語・4 文ずつ): 98fmplayer の README は FMP の対応を「形式を解析 (reverse-engineering) したついでに作ったもの」と述べる・FMP の仕様書は見つからなかった・FMP は Guu 氏が作った形式だと公開の資料 (modland の fmp.txt) が述べる・**FMP の著作権者の配布条件・許諾は確認できなかった**・上流の BSD-2-Clause は FMP の作者の権利を変えない・許諾を主張しない。FMP の作者には連絡していない。調べた一次の資料: 98fmplayer の README (リポジトリのページ)・modland の `FM sound driver (FMP)/fmp.txt`。どちらにも著作権・配布条件の記述は無かった。PMD の 4 つの文は 1 文字も変えていない: 上流の `provenance` に `provenance_engines: ["pmd"]` を足し、FMP の「このプレイヤーについて」には出さない (KAJA 氏の話は PMD のドライバの話)。「このプレイヤーについて」は `notices.json` の `fmp` の行を `noticesId: 'fmp'` で読む。

## 見られなかったこと

- **聴き取り**: 実機 (HTTPS) の耳での確認は F13。FMP の PCM は参照の実装の WAV との一致 (libopna の核) と自作の曲の内容で固めた。ymfm の核の FMP の音は、PMD と同じホストが作ることしか確かめていない。
- **実在の FMP の曲**: この機械にあるのは参照の実装の CC0 の 2 つだけ (どちらも FM1 の単音)。ADPCM・SSG・リズム・PDZF・FM3 の拡張は、自作の曲でしか動かしていない。**1 tick の読みの上限 2048・許し 8 は、実在の曲の最大に当てた値ではない** (全パートが毎 tick 音符を読んでも数十と見積もっただけ)。音色表の長さの数え方も、コンパイラの違う曲は未確認。
- 付属の PPZ8 のファイルに PZI を取るのは、エンジンの寛容 (98fmplayer は PVI だけ)。FMP が実際に PZI を名指すかは確かめていない。
- 音色の MML のコピー (画面): PMD の形のまま。FMP の形は C にあるが画面に出していない。SSG の音色表 (`fm98_fmp_ssg_tone`) も画面には出していない。
- `player-probe`・`viewer-probe` に FMP の確認は足していない (この 2 つは PMD の曲でプレイヤーと画面を測るもので、FMP は画面を変えていない)。FMP を実ブラウザで開く確認は `source-probe` の節 `fmp` (7 項目)。

## 検証

- Node: FMP 37 件 × 3 つの核・PMD の 3 ファイル (pmd-core 31・pmd-engine 51 (libopna は 50 + skip 1)・rhythm-rom 40) が通る。Python: `scripts/tests` 287 件 OK (skip 10 は前から)。
- ASan+UBSan の fuzz: 種 101・202 を各 1000 件でエラー 0 (直す前のパッチ)。直したパッチの結果は「レビューでの直し」の節と返事に書いた。変異 11 件が落ちる。Node の FMP は 40 件 (レビューでの直しで 3 件足した)。
- ページ: `eslint .` エラー 0 (警告 103 は前から)・`vitest run` 269 ファイル・2,419 件 (最初の全件の流しで `breakpoints.test.ts` が 5 秒の時間切れ 1 件: 単独で流すと通る・負荷による。ほかは全部通る)・`tsc -p tsconfig.app.json` は**自分の変えた所に型の誤りなし**。**RagSystemChat.tsx (29 行目) の `theme` の誤りが 1 件出る**: 別の作業 (追跡外の `apps/chat-ui/`) の側で、この段とは無関係。`tsc -b` の `node_modules/.tmp` の権限の報告 TS5033 は前から。
- 実ブラウザ: `player-probe` 76/76・`viewer-probe` 160/160・`source-probe` 全部通る (164 項目・secure と plain)。節 `fmp` (7 項目) が FMP の曲を開く確認。**`source-probe` の全部を流した最初の 1 回は、`dotm` と `fmp` の節の「プレビューが開かなかった」(20 秒待ち) で 2 つの局面が落ちた**: 2 回目は同じコードで全部通った (1 回目は同じ機械に重い処理が重なっていた)。
- `fm_audio.py check`・`notices --check` OK・`scripts/check-doc-links.py`・`check-code-doc-refs.py` OK・`assets-dist.py verify apps/fm-audio/fm-audio-assets.manifest.json` は NG のまま (最初の Release の前の状態で F0・F4 から変わらない)。
- 作業の場所 (`~/f3-work`・docker の出力・ネイティブの展開) は、最後に消した。
