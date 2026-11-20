# Furnace (`.fur`) と DefleMask (`.dmf`) のエンジンを WASM にできるか: 実現性の測定 (2026-11-20)

[fm-music-viewer-remaining-2026-11-15.md](../../plan/open/fm-music-viewer-remaining-2026-11-15.md) の F10。**実装はしていない。測った事実だけを書く。** 直し方・やる/やらないの判断は書かない (方針の文書の仕事)。

## 結論 (事実だけ)

- **GUI 抜き・emscripten で、`furnace.js` + `furnace.wasm` までリンクは通った** (ソースは 1 行も変えていない)。ただし **`USE_SNDFILE=ON` が要る** (下の試行 1)。
- **作った WASM は、起動して曲を読む前に `abort()` する** (試行 2・4)。原因は特定していない。したがって「曲を読んで PCM を返せる」ことは**確かめられていない**。
- 配布物として: `.wasm` は 4,147,287 バイト (gzip -9 で 1,375,767 バイト)。
- 本体のライセンスは GPL-2.0 以降 (CMake も `License: GPLv2` と出力する)。

## 測ったもの

| 項目 | 値 |
| --- | --- |
| ソース | tildearrow/furnace の master、コミット `93d646a571c15b9b9ba36774fa0fb7852f9917e3` (2026-11-20)。CMake の版は 0.6.8、起動時の表示は `Furnace version dev258`。サブモジュールを再帰で取ると 465 MB (うち `extern/` が 242 MB、`src/engine` は 7.9 MB・`.cpp` 206 本) |
| ビルド環境 | `emscripten/emsdk:4.0.10` (`fm_audio.py` と同じ版。ホストにあったイメージ)・docker・`--network none`・`--memory=6g --cpus=2`・ソースは読み取り専用でマウント |
| CMake の設定 | `-DBUILD_GUI=OFF -DUSE_SDL2=OFF -DUSE_RTMIDI=OFF -DWITH_PORTAUDIO=OFF -DWITH_JACK=OFF -DUSE_BACKWARD=OFF -DWITH_OGG=OFF -DWITH_MPEG=OFF -DWITH_LOCALE=OFF -DUSE_FREETYPE=OFF -DWITH_DEMOS=OFF -DWITH_INSTRUMENTS=OFF -DWITH_WAVETABLES=OFF`。出力: `Building headless`・`License: GPLv2`。`BUILD_GUI` は CMake 自身が「GUI を切るとヘッドレスのプレイヤーだけ作る」と書くオプション |
| Emscripten 向けの分岐 | `src/` と `CMakeLists.txt` に `EMSCRIPTEN`・`__EMSCRIPTEN__` は**見つからない** (上流は Emscripten を想定していない) |
| 作られるもの | 実行ファイル `furnace` 1 つだけ (`add_executable`)。ライブラリの target は無い。`src/main.cpp` と `src/cli/cli.cpp` が CLI (`-output` で WAV に書き出すなど)。外から呼べる C の API は無い (エンジンは C++ のクラス `DivEngine`) |
| 試行 1 (`USE_SNDFILE=OFF`) | 設定は通る。ビルドは **130 か所前後 (`-k`)** で同じ 1 つの形で落ちる: `src/engine/filePlayer.h:45:3: error: unknown type name 'SFWrapper'`。ヘッダは `HAVE_SNDFILE` が無いとき `SNDFILE`・`SF_INFO` の代わりだけ用意し、`SFWrapper sfw;` を無条件に宣言している。ビルド時間 118 秒 (`-j2`、失敗を含む) |
| 試行 2 (`USE_SNDFILE=ON`、同梱の libsndfile-modified) | 設定・コンパイル・リンクが全部通る。`furnace.js` 66,915 バイト・`furnace.wasm` **4,147,287 バイト** (gzip -9 で 1,375,767 バイト。brotli は測っていない)。設定からリンクまで 247 秒 (`-j2`・2 CPU・再現はしていない 1 回きり)。FFTW・fmt・zlib・klattsch・libsndfile が同梱のものから静的ライブラリになる。リンクに足したフラグは無い (スレッド・例外・メモリの増加は既定のまま) |
| 試行 2 の実行 | emsdk イメージの node 22.16.0 で `furnace.js` を読む (引数 `-output /w/o.wav -loops 0 /w/a.fur`、`a.fur` はリポジトリの `demos/opm/hope_for_the_dream.fur` を MEMFS に書いたもの)。出力は `Furnace version dev258`・`registering systems...`・`registering ROM exports...` の後に **`Aborted()`**。曲の読み込みまで進まない |
| 試行 3 (`EMCC_CFLAGS="-fexceptions -sALLOW_MEMORY_GROWTH=1 -sASSERTIONS=1 -sEXIT_RUNTIME=1"` で新しく設定) | **設定が `extern/fftw/CMakeLists.txt:107 math cannot parse the expression: "8 * "` で落ち、Makefile ができない** (`CMAKE_SIZEOF_VOID_P` が空になる)。`CMAKE_EXE_LINKER_FLAGS` に同じフラグを渡す形でも同じ。`-fexceptions` つきのビルドは**作れていない** |
| 試行 4 (試行 2 の作業ディレクトリの写しを `-sASSERTIONS=2 -sALLOW_MEMORY_GROWTH=1` でリンクし直す) | `furnace.wasm` 4,238,056 バイト。実行は同じ場所で `Aborted(native code called abort())` (`-fexceptions` なし・スレッドなし) |
| `abort()` の原因 | **特定していない**。事実として分かっていること: エンジンは `std::thread` を使う (`src/engine` に `<thread>`・`std::thread` の行が 31。`workPool.cpp`・`filePlayer.cpp` ほか)。上の WASM は `-pthread` なし・`-fexceptions` なしで作った。これらが原因かどうかは**確かめていない** |

## ライセンス (見つけたもの)

| 場所 | 内容 |
| --- | --- |
| `LICENSE` | 「Furnace の大部分は GNU GPL バージョン 2 以降」。ASIO SDK は GPLv3 (Steinberg の二重ライセンス)。**ASIO を有効にすると GPLv3 の実行ファイルになる** (`WITH_ASIO`、Windows 以外の既定は OFF)。「エミュレーションのコア・ライブラリ・ツールなど一部は、それぞれのソースや木にあるライセンス」 |
| 各ソースの先頭 (例 `src/engine/engine.cpp`) | GPL: 「バージョン 2、または (選ぶなら) それ以降」 |
| `extern/` の LICENSE | LGPL-2.1: ESFMu・Nuked-CQM・Nuked-OPL2-Lite・opl・opm・opn。GPL-2: Nuked-OPLL・Nuked-PSG・YM2151-LLE・YM2203-LLE・YM2414-LLE・YM2608-LLE・YM3812-LLE・YMF262-LLE・YMF276-LLE。MIT: emu2413・klattsch-cpp・pwrnoise・fmt・json。zlib ライセンス: vgsound_emu-modified・zlib。パブリックドメイン: adpcm。BSD 3 条項: adpcm-xq-s (David Bryant)・SAASound の `LICENCE` (BSD 型の文) |
| `src/engine/platform/sound/` の LICENSE | GPL-2: atomicssg・ymf278b・c64・c64_fp・sid2・tia。MIT: gb (Lior Halphon)・c64_d (DefleMask Team)。BSD 3 条項: ymfm (Aaron Giles) |
| 同梱しない・使わない | ヘッドレスの設定では SDL2・FreeType・RtMidi・PortAudio・JACK・Ogg/Vorbis/FLAC/MPEG は使わない (FLAC は `WITH_OGG` のときだけ) |
| デモ曲 | CMake の `WITH_DEMOS` の説明に「デモ曲は GPL ではない」とある (リポジトリの `demos/`)。試行 2 の実行には試験の入力として読み取りで使っただけで、取り込んでいない |

**ライセンスの判断が要る点は見つけていない** (全体は GPL-2+ で、方針の「GPL 系は許してある」の範囲。BSD 型・MIT・LGPL の部品は GPL-2+ の束と並べて持てる形)。`notices.json` に足すとしたら、上の `extern/` と `sound/` の表が出どころ。

## 形式について (見つけたもの)

- `src/engine/fileOps/` に `fur.cpp`・`dmf.cpp` (DefleMask の `.dmf`)・`fc.cpp`・`ftm.cpp`・`it.cpp`・`mod.cpp`・`s3m.cpp`・`xm.cpp`・`tfm.cpp`・`pvi.cpp`・`pzi.cpp`・`ppc.cpp`・`p86.cpp`・`pdx.cpp` ほか。**`.dmf` も `.fur` と同じエンジンが読む**。
- 形式の文書: `papers/format.md` (`.fur`)・`papers/oldIns.md`・`papers/newIns.md`。DefleMask の `.dmf` の仕様は DefleMask 側 (`DMF_SPECS`) の公開文書。
- 対応チップは `src/engine/sysDef.cpp` に `DIV_SYSTEM_` が 169 行。**全部が 1 つの WASM に入る** (チップごとの切り分けのビルド設定は無い)。

## 測っていないこと

- ブラウザでの実行・速さ・メモリ (Node のみ。Worker・AudioWorklet・SharedArrayBuffer は未確認)。
- `-pthread` つき・`-fexceptions` つきのビルド (試行 3 の設定の失敗のため作れていない)。`-O2`・`-O3`・`wasm-opt` の違いによる大きさ。brotli。
- `.dmf` を読むこと (実行が曲の読み込みまで進まない)。
- WASM から曲のメタデータや PCM を取り出す口 (CLI の `main` 以外に無い。作っていない)。
- 他の形式 (`.fur` の版違い) との互換。

## 片付け

作業ディレクトリ (`~/fm-f10-furnace` 465 MB・`~/fm-f10-build*`・スクラッチ) は測り終えたので消した。docker のイメージは元からあったものだけを使った (追加の pull は無い)。
