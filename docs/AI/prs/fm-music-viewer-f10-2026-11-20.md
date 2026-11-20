# FM 音源ビューア F10: Furnace のエンジン (`furnace`・`.fur` `.dmf`) (2026-11-20)

方針: [fm-music-viewer-remaining-2026-11-15.md](../plan/open/fm-music-viewer-remaining-2026-11-15.md) の F10。調査: [fm-furnace-feasibility-2026-11-20.md](../research/done/fm-furnace-feasibility-2026-11-20.md) (abort の原因と、pthread 無しで PCM が出ること)。雛形: [F8](fm-music-viewer-f8-2026-11-15.md) (GME)・[F3](fm-music-viewer-f3-2026-11-15.md)。
**実装・検証まで。耳での確認は F13 (耳では聞いていない)。実ブラウザでの目視はしていない。コミットは写し (`~/fm-f11`) でして push していない。**

## 決め

| 決め | 内容 |
| --- | --- |
| 別の WASM (`furnace.wasm`) | Furnace のエンジン (`DivEngine`: チップの核・曲の読み込み・プレイヤー) をそのまま。ラッパー (`apps/fm-audio/furnace/wrapper.cpp`) が足すのは、曲 1 つのメインスレッドでの読み込み・`nextBuf` による PCM・画面の状態・曲の長さとループ・上限だけ。API は GME と同じ形 (`fmfur_*`)。サンプルレートは 44100 Hz (GME・FMDSP と同じ。Furnace の既定でもある) |
| 上流 (5 つ) | `furnace` (tildearrow/furnace・コミット `93d646a5…`・GPL-2.0-or-later、部品の LGPL-2.1・GPL-2・MIT・BSD-3・zlib・Unlicense は `provenance` に事実として。ASIO は有効にしていない) と、tarball では空の submodule の 4 つ: `fmt` (MIT)・`adpcm` (Unlicense)・`json` (MIT)・`ym2414-lle` (GPL-2)。ライセンスの文は `licenses/` に取り込んだ (`fm_audio.py pin`)。許諾は主張しない。`fm_audio.py` の `DOWNLOAD_MAX_BYTES` を 64 MiB から 128 MiB に上げた (Furnace の tarball は 79 MB) |
| パッチ `furnace-wasm.patch` (3 か所) | **pthread 無しで動かす**ため (本体のページは cross-origin isolated でない)。(1) `DivEngine::preInit` の `startLogFile` (ログファイルのスレッド。起動で必ず作られ、WASM では例外になる)・(2) `DivConfig::save` (ファイルシステムが無い WASM で設定の書き込みが fd 0 へ書く)・(3) PC スピーカーのチップの `reset` が作る実機の出力のスレッド (PC スピーカーのチップを持つ曲が読めなくなる: 試験が見つけて足した)。どれも `#ifndef __EMSCRIPTEN__`/`#ifdef __EMSCRIPTEN__` の最小の変更。**`-fno-access-control` で私物に届く手は使わない** |
| 他にスレッドを作る道 | 固定した tarball で `new std::thread(` を数えた: ログ (パッチ)・PC スピーカー (パッチ)・`workPool.cpp` (描画の作業プール。`renderPoolThreads` の既定 0 でスレッドを作らず、作るのも `try/catch` で受ける)・`filePlayer.cpp` (サンプルのファイルのプレイヤー)・`wavOps.cpp` (音声の書き出し)・`export/*.cpp` (ROM の書き出し)・`audio/pipe.cpp` (音声の出力先)・`gui/` (ビルドしない)。残りはラッパーが呼ばない道。`test_fm_audio_furnace.py` が、tarball を開けて同じ数え方をし、増えたら落ちる |
| ビルド | `build.sh`: `emcmake cmake` (`BUILD_GUI=OFF`・SDL・MIDI・音声出力・Ogg・MPEG・ロケール・FreeType なし・同梱の libsndfile はあり) でエンジンの全ソースをコンパイルし、`main.cpp` と CLI を除いたオブジェクトをラッパーとリンクする (CMake の実行ファイルは作らない)。**C++ の WebAssembly 例外 (`-fwasm-exceptions`) と RTTI** (ローダーが例外で終わりを知らせる。共通のフラグは両方を切るので、あとから足す)・**スタック 8 MiB** (既定の 256 KiB は曲の読み込みで `stack overflow`)・初期メモリ 32 MiB・上限 512 MiB。`.wasm` 約 3.57 MB (gzip -9 で 1.17 MB) |
| 読む形式 | **`.fur` と `.dmf` だけ**。エンジンはトラッカーの形式 (MOD・IT・S3M・XM・FC・MIDI ほか) も読むので、ラッパーが先頭 16 バイトの印 (zlib なら 1 つ開けたもの。`-Furnace module-`・`Furnace-B module`・`.DelekDefleMask.`) を先に見て、ほかは `ERR_FORMAT` にする |
| 拡張子 (ページと server) | **`.fur` と `.dmf` は共有の拡張子にして、両方の行に sniff** (`furnaceSniff.ts`・`core/src/song_text.rs` の `furnace_kind`: 展開した頭が印か)。`.dmf` は X-Tracker のモジュール (トラッカープレイヤー) の拡張子でもあるので、レジストリで fm-music をトラッカーの前に置き、sniff が通らないものはトラッカーに残る。`.fur` は専有から共有に移した。server は `flate2` を `rag-core` の依存に足した |
| 曲の長さとループ | **エンジンの持つ値から**: 読み込みの後に `calcSongTimestamps()` で `DivSubSong::ts` (長さ・ループの始めの時刻・ループできるか) を出させる。`measure` は 1 パスの長さ + (ループ - 1) × ループの本体 (30 分を超えない)。**ループの回数**は、曲の位置 (オーダーと行) が戻るのを数える (Furnace の `getLoopsLeft` は音声の書き出しのためのもので、再生の値ではない) |
| 例外 | エンジンが投げる例外 (終わりの先の読み・壊れた添字・メモリ) は、`fmfur_load` `fmfur_render` `fmfur_state` の中で `catch` して戻り値にする。**出すと WebAssembly の例外が JS に出る** (fuzz の最初の版が見つけた)。読み込みの失敗は曲を残さない |
| 状態 | GME と同じ並び (ヘッダ 16 語・チャンネル 8 語ずつ) で**チャンネルは 64 まで** (マスクは 2 語: 低い 32 が `opna`・高い 32 が `ppz8`)。メーターはチャンネルの状態の音量 (ノートが鳴っているとき) で、実際の音の大きさではない。音色の表は持たない。サブソングは「曲の番号」の送りになる |
| PCM の丸め | ラッパーは libsndfile と同じ変換 (32767 倍して最も近い整数に丸める) で 16 ビットにする: 最初の版は切り捨てで、ネイティブの WAV と 1 だけ違うサンプルが大半だった |

## 作ったもの

| 場所 | 中身 |
| --- | --- |
| `apps/fm-audio/furnace/wrapper.cpp`・`build.sh` (**新規**) | ラッパー・ビルド (`FM_AUDIO_FURNACE_KEEP=1` で作業のオブジェクトを残す: ラッパーを直す人の道具で、束を作るビルドは使わない) |
| `apps/fm-audio/patches/furnace-wasm.patch`・`licenses/*` (**新規**)・`engines.json`・`notices.json`・`THIRD_PARTY_NOTICES.txt` | パッチ・5 つの上流とエンジンの行・出どころ (事実だけ) |
| `scripts/fm-audio/furnace-test/` (**新規**) | `furnace-engine.test.mjs` (Node の試験・fuzz)・`furnace-client.mjs`・`fixtures/` (自作の 4 つ)・`golden-furnace.json`・`native/` (ネイティブのビルドと、Furnace 自身の `saveFur`・`saveDMF` で曲を作る `maker.cpp`)・`reference.sh`・`compare-native.mjs` |
| `scripts/tests/test_fm_audio_furnace.py` (**新規**) | エンジンの行・上流とパッチ・スレッドを作る場所の数・ビルドの一覧・ラッパーの検め・ページとラッパーの並びの一致・Node の試験を走らせる |
| ページ: `furnaceSniff.ts`・`furState.ts`・`furCore.ts`・`furView.ts`・`furRuntime.ts`・`furEngineView.ts`・`engines/furnace.worker.ts`・`fmEngines.ts` の 2 行・`fmEnvironment.ts`・`Registry.tsx` (fm-music をトラッカーの前に)・`fileExtensions.ts` | GME のページ側の写しを 64 チャンネル・2 語のマスク・Furnace の言葉に直したもの |
| server | `core/src/song_text.rs` (`furnace_kind`・`looks_like_fur`・`looks_like_dmf`)・`media_types.rs` (`fur` を専有から共有へ・`dmf` を足す)・`core/Cargo.toml` (`flate2`) |
| 試験 | `furnaceSniff`・`furView`・`furEngine` (本物の WASM をセッションの下で)・`fmEngines`・`fileExtensions`・`fmSongRows`・`serverThumbnailExtensions`・`registry` (表の行) |

## 検証

- **ネイティブとの一致** (`reference.sh`・`compare-native.mjs`): 同じソース・同じパッチのネイティブの Furnace (`-output x.wav -loops 0`: 16 ビット・44100 Hz) の WAV と、WASM の PCM を、自作の 4 つの曲の最初の 3 秒 (132,300 フレーム) で比べた。**Genesis の `.fur` と `.dmf` は 1 サンプルも違わない**。そのほかは、1 だけ違うサンプルがある (NES を足した曲は 264,600 のうち 132): 浮動小数の演算がネイティブ (x86) と WASM で最後の桁が違うか、丸めの境目と思われる (原因は調べていない)。一致の許す差は 1 以内。ゴールデン (`golden-furnace.json`) は **WASM の PCM の sha256 で、ネイティブとの比べで 1 以内だったもの**。
- **公開の実物**: 公開の DefleMask の曲を 1 つ確かめた: `simondotm/dmf-player` (MIT) の `exception.dmf` (1,533 バイト・コミット `2b0eff47`・DefleMask 版 24・SMS)。ページの sniff は `dmf`・エンジンは読み込み (`format` 2・4 チャンネル・曲名と作者が出る・1.5 秒の長さ・30 ms で 10 秒分の PCM)。Furnace のデモの `.fur` (`hope_for_the_dream.fur`・`Ibiza.fur`) も読み、`hope_for_the_dream.fur` は 76.8 秒・ループの始め 0。デモはライセンスの文が GPL でないので、リポジトリには入れていない。公開の `.dmf` のほかの検索 (GitHub のコード検索) は、`.dmf` が BYOND の画面の定義の拡張子でもあるため、見つからなかった。
- **Node の試験** (`furnace-engine.test.mjs`・18 件): 輸出の一覧・レイアウト・バッファの貸し借り・4 つの曲 (形式・チャンネル・ゴールデン・同じバイトが同じ PCM・呼び出しの大きさが違っても同じ PCM)・曲名と作者とチャンネル名・鍵とレベル・マスク (全部のチャンネルが静かになる・1 つで変わる)・skip と render の一致・ループの数え方と長さ (ネイティブの 141,122 フレームに 2,000 以内)・`measure`・拒否 (空・大きさ・自分のものでないポインタ・サブソングの番号・ノイズ・テキスト・zlib の別のもの・MOD (エンジンは読む)・壊れた曲・前の曲を変えない)。
- **fuzz**: 展開した曲 (4 つの曲) の欄を、端の値 (0・1・2・3・7・8・15・16・…・0xffffffff) か乱数で 1・2・4 バイトずつ書き換え、切り詰め・複写・一部の削除を混ぜ、zlib に戻す (1 割は戻さずそのまま) 壊れた曲を、**4 つの種 (101・202・303・404) × 900 件**。読めたものは render・state・measure・マスクの変更まで流し、WebAssembly の trap も JS の例外も 0。種のたびに最後に良い曲を読み直して同じ PCM が出ることを確かめる。**fuzz の「0」は件数の下限で、穴が無い証明ではない**: 曲の欄を書き換える壊し方で、チップの選びや楽器の中身を目指す構造は持っていない。最初の版は C++ の例外が WebAssembly の例外として JS に出た (上の「例外」)。
- **変異** (6 件。1 つずつ入れて Node の試験を流し、戻した): どのファイルも曲と認める・自分のものでないポインタを通す・マスクを次の曲に掛けない・`catch (...)` を外す (`catch (int)`)・スタックを 64 KiB に・ループを数えない → 全部落ちる (落ちた件数 1・1・1・4・15・1)。
- 件数: Rust `rag-core` の `song_text`・`media_types` 40 件・vitest 全体 (`chat/` の 2 ファイルと `unusedExports` を除く。下) ・Python `test_fm_audio_furnace.py` 12 件 (Node の試験を含む)。

## 見られなかったこと・注意

- **耳では聞いていない** (F13)。ネイティブとの一致は、同じエンジンの同じ入力の PCM の一致で、Furnace が正しい音を出すことの確認ではない。**実ブラウザ (Worker・AudioWorklet・本体のページの CSP) での動作は見ていない**: Node で WASM を動かした。例外の WebAssembly 形式 (`-fwasm-exceptions`) は Chrome 95・Firefox 100・Safari 15.2 以降。
- **メーターの意味**: Furnace のチャンネルの状態の音量で、実際の音の大きさではない。チャンネルが 64 を超える曲は、残りが鳴るが画面に出ない。鍵の高さは「C-0 からの半音」で、サンプルのチップ (ノートが無いもの) の鍵は C-0 未満が `null` になる。
- **チップのリセットが作る thread**: PC スピーカー以外にも、上流が将来足すチップが作るかもしれない。`test_fm_audio_furnace.py` が数える。
- Furnace が読むほかの形式 (MOD・IT・FC・FTM ほか) は、ラッパーが断る (拡張子はビューアが取らない)。
- `GME_FLAG` を `unusedExports` が挙げる件は、今は出ない。`src/chat/__tests__/` の 2 つ (`scoreViewer`・`chatHostPieces`) は、写しの `node_modules` に `abcjs` が無くて落ちる (origin の変更で、私のものではない)。
