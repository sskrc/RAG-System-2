# FM 音源系ファイルのビューア (FMDSP 風) を足す (2026-11-14)

**2026-11-15 に分けた (最終の整理)**: 済んだ段 (F0・F1・F2a〜F2d・F2e-1・F2e-3・F3・F4・F6・F7・F12 の PMD の分・F14a〜F14c) はこの文書に残して `done/` に置く。コードのコメントが元の名前でこの設計 (§3 ほか) を指しているため、名前は済んだ側に残した。残った段 (F2e-2・F5・F8・F9・F10・F11 の音色ファイル・F12 のサーバー側の残り・F13) と、細かい残りと、利用者にしかできないことは [../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md) (`plan/open/`) に移した。下の表で「→ remaining」とある行がそれ。表の行の番号 (F5 など) はコードのコメントが指しているので、行は消さずに残してある。

元: [fm-music-viewer-2026-11-14.md](../../research/done/fm-music-viewer-2026-11-14.md) (research。形式・コア・プレイヤー・原音の問題・組み込みの制約・選択肢 A〜E・未確認)。

**2026-11-14 に F1 を直した (U5)**: 利用者が ui-kit の解体を決めた (AI-Router の `ui-kit-dissolution-2026-11-14.md`)。拡張子の表は RAG-System の持ち物 `apps/frontend-web/src/utils/fileExtensions.ts` に戻った ([ui-kit-dissolution-u4a-2026-11-14.md](../../prs/ui-kit-dissolution-u4a-2026-11-14.md))。そのため **F1 は「ui-kit に kind を足して Release を切る」ではなく「この表に kind と拡張子を足す」**になり、ui-kit のリポジトリ・Release・利用者の許可は要らない。調査 (research) の ui-kit の表の記述は、その時点の事実のまま残す。

この文書は**判断**を書く。事実 (ライセンス・精度・保守の日付・API) は調査にあり、ここでは繰り返さず、節の番号 (§) で指す。
記号は調査と同じ: **【事】** は調査で確かめた事実、**【推】** は確かめていない推定。
調査の【推】を前提にした判断は、その段の最初の測定で確かめる (§8)。覆ったら、この文書を直す。

## 1. 目的と決めたこと (利用者の指示、2026-11-14)

1. **要望**: FMDSP のようなもの。**楽器 (音色) も表示する**。**なるべくオリジナルに近い音**。**なるべく多くのファイル形式に対応する**。
2. **ライセンス**: GPL 系も許す (EmulatorJS・eSpeak NG と同じ扱い。RAG-System に LICENSE は無い)。BSD/MIT に限らない。
   ただし、同梱するライブラリの**著作権表示・ライセンス文・ソースの入手先を配布物に載せる仕組み**を作る (§3.4)。
3. **YM2608 のリズム ROM**: 一次の根拠が無いので、**実機の ROM を同梱しない・持ち込みを要求しない**。代替サンプルを**自作**する (§3.5)。
   原音に近くないことは、画面と文書に書く。
4. **dev (平文 HTTP) では再生しない** (AudioWorklet が secure context 限定。TrackerPlayer と同じ)。表示と音色の確認は dev でもできる形にし、画面で「再生には HTTPS が要る」と伝える (§3.3)。
5. **対象の優先**: **PMD と FMP を最優先** (FMDSP の対象形式。音色表示と FMDSP 風の画面が最初から揃う)。そのあと VGM/S98・MDX・KSS・GME 系・MUCOM88 などへ広げる。
6. 配布前で、古いものの互換は考えない (記憶 `nothing-distributed-no-compat`)。旧名の受け口・移行のコードは置かない。

判断の物差しは**完成品の質**。実装の大きさ・手間は、各案の「コスト」の欄に分けて書き、選ぶ理由にしない (記憶 `judge-by-end-state-quality`)。

## 2. 全体の設計: 調査の選択肢 A〜E から選ぶ

### 2.1 結論

**E (混成) を取る。ただし中身は次の 5 つに決める。**

| 決め | 内容 |
| --- | --- |
| 実行の場所 | **ブラウザの中** (形式ごとの WASM を Dedicated Worker で走らせ、AudioWorklet で鳴らす)。サーバーで音声に変換して聴かせる案 (D) と、外のプレイヤーを iframe で埋め込む案 (C) は採らない (§2.2) |
| PMD・FMP | **98fmplayer (BSD-2) のドライバとチップのコアを、自前のラッパーでビルドする**。`98fmplayer-webasm` には**依存しない** (§2.3) |
| ほかの形式 | **形式の系統ごとに別の WASM を、上流のソースを固定してから自前のビルドで作る**。VGM・S98・GYM・DRO は libvgm、MDX は mdxmini、MSX 系は libkss、NSF・HES・SPC・GBS・AY・SAP は GME |
| 1 つの WASM に束ねない | 系統ごとに 1 ファイル。ライセンスの混ざりを系統の中に閉じ込め (PMD/FMP の WASM は BSD-2 だけ)、必要な形式のものだけを遅延して読む |
| 画面は 1 つ | **ビューア 1 つ (React) + 形式 → エンジンのレジストリ (1 行が 1 実装)**。画面は FMDSP の配置を借りて**自前で描く** (98fmplayer の `fmdsp/` のソフトウェア描画は使わない: §2.4) |

### 2.2 A〜E の比べ方 (質で)

| 案 | 質の面の利点 | 質の面の欠点 | 判断 |
| --- | --- | --- | --- |
| A 既存の WASM を組み合わせる | PMD/FMP の描画・ミュート・Worker/Worklet が既にある | 形式ごとに API・保守・ライセンスが別。RAG-System の `relative` API・共有・テーマ・キー操作・`PlaybackAnchor` に合わない作りを抱える。保守が薄い (調査 §4 の 98fmplayer-webasm) | 部品としては取る (上流のコア)。**そのままの完成品としては取らない** |
| B ドライバから自作 | 契約・状態の取り出しを自由に決められる | 再実装の細部の差 (PMDWin との差) の責任を負うだけで、98fmplayer 以上の音にならない。FMP は仕様書が無く逆解析 | **採らない**。ドライバは 98fmplayer に任せ、足りない所だけ fork で直す (§3.2) |
| C iframe で埋め込む | 作りがそのまま | 外のオリジンのコードを走らせる。ファイルを渡す入口が無い (98fmplayer-webasm の README)。共有・テーマ・キー・付属ファイルとの統合が弱い。外部サービスの枠の問題も出る (§7.3) | **採らない** |
| D サーバーで音声に変換 | dev でも `<audio>` で鳴る | **ミュート/ソロ・鍵盤・メーター・音色の表示が出せない** (出すには「サンプルと同期した状態の列」を別に作って渡す)。ROM の置き換えも難しい。ffmpeg の libgme は FM の細部と PMD・MDX・S98 を鳴らさない | **採らない**。サーバーは曲名などのタグの取り出しだけ (F12) |
| E 混成 | 形式ごとに最良の実装を選べる | 実装の数だけ保守が要る | **採る**。「1 行が 1 実装」で足し引きできるのが利点 |

「実機のドライバをそのまま走らせる」方式 (QuuBee は PMD.COM を 386 エミュレータで走らせる。Open MUCOM88 は Z80 ドライバを走らせる。§5.3) は、**ドライバの解釈は最も元に近い**。
ただし PC-98 のエミュレータごとなので大きく、**チャンネルの状態・音色を取り出す口が無い** (メモリを覗く作りになり壊れやすい)。
FMDSP 風の画面と音色表示が要望の中心なので、**配布するものとしては採らない**。ただし**聞き比べの基準**には使える (F2e)。

### 2.3 PMD・FMP: `98fmplayer-webasm` を使うか、自前のラッパーか

| | `98fmplayer-webasm` (w-dee) をベンダリングする | **98fmplayer を自前のラッパーでビルドする (採用)** |
| --- | --- | --- |
| 音・ドライバ | 同じ (中身は 98fmplayer の C) | 同じ |
| 付属ファイル (`.ppc` `.pvi`) | 資産の登録が「ファイル選択/ZIP の名前空間」前提。`relative` API に合わせるには移植側を直す | JS から `relative` API で引き、名前を渡す口を最初から作る |
| 状態の取り出し | 描画 (fmdsp) の絵だけが Worker から出る。**音色のパラメータの表は WASM 版に無い** | 状態 API (`fmdriver_work` のトラック状態・`tonedata_from_opna`) を JS に渡す。**音色の表と鍵盤を DOM と Canvas で自前に描ける** (アクセシビリティ・テーマ・スマホの配置) |
| キー操作・テーマ | Canvas の中で `keydown` を持つ。RAG-System の規約 (ディスパッチャ・ESLint で外の keydown 禁止) と別系統で、調停が要る | 最初から `src/shortcuts/` に載せる |
| 保守・ライセンス | 2026-07 にできた新しいリポジトリ (★1・約 10 コミット)。**LICENSE ファイルが無い** (§4)。依存すると、その欠落が RAG-System の配布物の欠落になる | 依存するのは **98fmplayer (BSD-2、LICENSE あり)** だけ。移植側のコードを**写さない**限り、LICENSE の問題は起きない |
| コスト | 小さい | ラッパーの C (数百行)・ビルド・Worker/Worklet を自前で書く |

**自前のラッパーを取る**。移植側から借りるのは**設計の考え方**だけ (Worker が WASM と再サンプルと先読みを持ち、PCM を AudioWorklet に MessageChannel で渡す。絵と音を同じ世代番号で結ぶ。SharedArrayBuffer を使わない)。コードは写さない。
写したくなったら、その前に作者に LICENSE を確かめる (§9)。

98fmplayer 自体は**ソースを fork せず、固定したコミットのソース + RAG-System の側のパッチ**で持つ (§3.4)。PPS・P86・外部音色など欠けた所を埋めるのはパッチ (F2e)。

### 2.4 画面を自前で描く理由

98fmplayer の `fmdsp/` は 640×400 のソフトウェア描画で、色・フォント・キー操作を C の側が持つ。DOM のテーマ (light/dark)・スマホの幅・`.vw-*` の語彙・a11y (`aria-pressed` のミュート、表の読み上げ)・
ショートカットの規約と合わない。**FMDSP の「配置」(17ch のレベルメーター・10ch の鍵盤・番号の数値・スペクトラム) を借りて、React/Canvas で描く**。
描画データの色は `<dir>/palette.ts` に集める (`viewerColors.test.ts`)。FMDSP の配色は Canvas のパレットとして持ち、DOM のテーマとは別 (§7.1)。
フォントは**ブラウザの等幅**を既定とし、ドット字形のフォント (Shinonome は Public Domain と調査にある) を使うかは F2c で原文を確かめてから決める (§9)。

## 3. 設計の中身

### 3.1 ビューアとレジストリ

```
Viewers/Audio/FmMusic/
  FmMusicViewer.tsx        ビューア (React)。レジストリから行を引く。形式を知らない (F2c)
  fmEngines.ts             レジストリ: 1 行 = 1 実装 (下) (F2d)
  engine-protocol.ts       ページ・Worker・Worklet の取り決め (型 1 つ) (F2b)
  engineCore.ts            エンジンの契約 FmEngineCore (§3.2) (F2b)
  pmdCore.ts               PMD の WASM をその契約にするもの。エンジンを足すときは core を 1 つ足す (F2b)
  engineSession.ts         Worker の中身 (ロード・先読み・シーク・長さ・終わり・失敗)。Worker から切り離してある (F2b)
  workerShell.ts           Worker の殻のロジック。engines/<id>.worker.ts はそれを呼ぶ数行 (F2b)
  engines/<id>.worker.ts   Worker (WASM を持つ)
  pcmQueue.ts              AudioWorklet が鳴らす列。時計の結びがここ (F2b)
  fm.worklet.ts            AudioWorklet の殻。Vite が作る (`?worker&url`)。public/ の JS ではない (F2b)
  clock.ts                 音が出せるかの判定 (isSecureContext) と無音の時計 (F2b)
  audioOutput.ts           AudioContext (エンジンの周波数) と Worklet (F2b)
  fmPlayer.ts              画面が使う 1 つのオブジェクト。PlaybackAnchor 1 本・epoch・監視の時計 (F2b)
  fmRuntime.ts             本物の環境 (Vite の Worker・エンジンの URL) (F2b)
  pmdState.ts              状態の語をオブジェクトにする (F2b)
  palette.ts               描画データの色 (F2c)
```

**F2b で §3.1 の一覧を実際の置き場に直した** (2026-11-14。`fm.worklet.js (public)` と `clock.ts` の役目が変わった)。理由: `public/libs/fm-audio/` は束 (git 管理外) の置き場で、ソースの置き場ではない (§3.4 の「Worker と Worklet はソース (TS) が正本」と合わせる)。Worklet を TS にして Vite が作れば型が付き、列の計算 (`pcmQueue.ts`) を vitest で動かせる。`PlaybackAnchor` は `Viewers/Common/playbackClock.ts` に出した (MIDI と共有。複製しない)。アンカーを置くのは `fmPlayer.ts` で、`clock.ts` はそこに時計を渡す側。

レジストリの 1 行 (`FmEngineRow`):

| 欄 | 中身 |
| --- | --- |
| `id` | `pmd` `fmp` `vgm` `mdx` … |
| `extensions` | 持ち主の拡張子 (専有) と、他の形式と共有する拡張子 (§4) |
| `sniff(head, name)` | 共有の拡張子で、head (64 KiB まで) がその形式か。`Registry.tsx` の `sniff` にそのまま渡る |
| `companions(head)` | 曲が名前で指す付属ファイル (PCM バンク・`.pdx` など)。**ファイル名だけ**を返す (§3.6) |
| `load()` | `import()` で Worker とその WASM を遅延して読む |
| `chips` / `channels` | 画面のチャンネルの並べ方 (FM×6・SSG×3・リズム・ADPCM …) |
| `toneSchema` | 音色の表の列 (OPN/OPNA・OPM・OPL・OPLL・SSG・なし) |
| `features` | ミュート/ソロ・シーク・ループ回数・リズム ROM の置き換え (`ym2608_adpcm_rom.bin`) |

**Viewers の `Registry.tsx` には 1 行** (`id: 'fm-music'`、`extensions` は拡張子の表の kind から、`test` は `fmEngines.ts` の表で**実装済みの拡張子だけ**を通す、共有の拡張子は `sniff`)。
実装前の拡張子は拡張子の表の kind に入っていても通さない (今のままテキスト/16 進で開く)。`viewerExtensionCoverage()` が `extensions` ⊇ `test` を見るので、`extensions` も表から作る。

### 3.2 エンジンの契約 (Worker の中)

どのエンジンも、同じ取り決めで話す (WASM の C 関数は系統ごとに違うので、Worker の TS が揃える)。

- `load(song: Uint8Array, companions: Map<name, Uint8Array>, options) → SongInfo` … 曲名・作曲者・コメント (**元のバイト列**を返し、デコードはビューアが `TextDecoder('shift_jis')` で行う。画面には React のテキストで出し、HTML にしない)・チップ・チャンネルの表・ループ情報・不足した付属ファイルの名前。
- `render(frames) → { pcm, state }` … 出力のレートで PCM を作る。**再サンプルはしない**: `AudioContext` をエンジンの周波数 (OPNA の FM は 55467 Hz。§5.2) で作り、変換はブラウザが出力の周波数へ 1 回行う (F2b で変えた。理由: F2a は再サンプラを入れておらず、この作りなら再サンプルのコードも外のライブラリも要らず、ブラウザに渡る標本がエンジンの標本そのものになる。引き換えに、変換の質はブラウザ任せで、ブラウザがその周波数で作らなければ (`ctx.sampleRate` が違う) 鳴らさず、無音の実行に落ちる。Safari/iOS・聴き取りは F2c/F13 で確かめ、問題が出れば Worker か Worklet の中の再サンプルに替える)。**ブロックごとに `epoch` と曲の時刻の範囲と、そのブロックの終わりの状態**を付ける。
- `state` … チャンネルごとに `playing`・`key`・`tone` 番号・`volume`・`gate`・`detune`・レベル (ピーク)、チップのレジスタの写し。PMD/FMP は 98fmplayer の `fmdriver_track_status` から。そのほかはレジスタ列から作る (§6.2)。
- `tones() → Tone[]` … (F2b では `load` の返り値 `info.tones` になった。`renderTo` はセッションの seek のジョブ、ミュートは `mask`。契約の実際は `engineCore.ts`) 曲のファイルに入っている音色の一覧 (PMD は 26 バイトずつ、FMP は 25 バイトずつ)。ファイルに音色が無い形式 (VGM・S98・MDX の動作中) は、**チップのレジスタから再構成した音色**を、聴いた順に重複を除いて足していく (`tonedata_from_opna` の考え方。§6.2)。
- `renderTo(sec)` … **音を出さずに**曲の時刻まで進めて状態を返す。シークと「無音の確認」(§3.3) が使う。ドライバにシークは無いので、**先頭から高速に回す**。回す速さは F2a で測る (§8)。
- `setMute(channel, bool)` ・ `setSolo(...)` ・ `setLoops(n)` ・ `setRhythmRom(bytes | null)`。

安全 (★): 曲のバイト列は**信用しないデータ**を C が解釈する。WASM の境界でメモリは守られるが、止まらない曲・巨大な確保は残る。対策を契約に入れる。
(1) 1 ブロックあたりの**ドライバの進めの上限** (超えたら Worker が `error: stalled` を返し、ビューアが Worker を捨てる)。(2) WASM の最大メモリを固定する (`-sMAXIMUM_MEMORY`、上限は F0 で決める)。
(3) 曲の大きさの上限は `parseLimits.ts` に載せる。(4) 付属ファイルの名前は**ファイル名だけ** (§3.6)。(5) F13 でファイルを壊して流す試験 (fuzz) を行う。

### 3.3 音の時計・Worker・AudioWorklet・dev の扱い

- **時計は `PlaybackAnchor { positionSec, startedAtCtx, rate }` 1 本**に揃える (記憶 `midi-player-timing-harness`)。`Tone.now()` のような先読みの足された時刻を使わず、`AudioContext.currentTime` を使う。
  型は `midiTiming.ts` にあるものを、**共有の場所へ出して MIDI と FM の両方が読む** (複製しない)。出し方は F2b で決める。
- 流れ: Worker が PCM を先読みで作り (数百 ms 分)、**MessageChannel の片方を AudioWorklet に渡して**直接送る (メインスレッドを音の道に入れない)。
  Worklet は取り出したフレーム数と `currentTime` を定期的に返す → ビューアがアンカーを置く。画面 (メーター・鍵盤・音色) は `rAF` で `songSecondsAt(anchor, ctx.currentTime)` の時刻の**状態**を、`epoch` が合うブロックから引いて描く。
  シーク・曲の差し替え (`load`)・Worker の作り直しで `epoch` を上げ、古いブロックを捨てる。**ループ回数の変更では上げない** (F2b で変えた。理由: ループ回数の変更は PCM の流れを途切れさせず、同じ位置から続くので、捨てるものが無い。変わるのは終わる位置と長さだけで、`measured` で知らせる。すでに `end` を送った後に増やしても再開しない: 次の `seek` か `load` から)。SharedArrayBuffer は**使わない** (COOP/COEP を要さない)。
- **dev の扱い**: `window.isSecureContext` が偽、または `AudioWorkletNode` が無ければ (**非 secure context でも `AudioWorkletNode` は定義されている**ので、判定の主は `isSecureContext`。F0 の実測、§8)、再生ボタンは出さずに `preview.fmMusic.needsSecureContext` (TrackerPlayer の `preview.tracker.needsSecureContext` と同じ作り) を出す。
  それでも**曲名・コメント・チャンネルの表・音色の一覧・付属ファイルの有無・シークバーでの状態の確認**は動く (Worker は secure context を要さない)。
  さらに**無音の仮の時計** (`performance.now()` を使う `PlaybackAnchor`) で状態を進める「無音で進める」を出す。メーター・鍵盤・音色の動きが dev で見える。画面には**無音であること**を明示する。
  AudioContext 版と仮の時計は、同じ `PlaybackAnchor` を返す (画面の側は時計の種類を知らない)。
- CSP (本番): `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:` の下で、同じオリジンの Worker・WASM・AudioWorklet のモジュールが通ることを**実測**する (§8)。
  Emscripten は `-sDYNAMIC_EXECUTION=0` (`new Function`・`eval` を出さない。STEP の先例のように worker だけ別の CSP を付ける道は**取らない**)。成果物に `eval(`・`new Function` が無いことを F0 の検査にする。
  配る場所は `/libs/fm-audio/` (同じオリジン)。Vite の dev は public/ のファイルの `import()` を拒むので、Worklet は `audioWorklet.addModule(url)`、Worker は `new Worker(url)` で読む (TrackerPlayer の `@vite-ignore` と同じ理由)。
- キー操作: `src/shortcuts/` のレジストリに載せる (外の `keydown` は ESLint で禁止)。再生/一時停止・チャンネルのミュート (数字)・ソロ (Shift+数字)・音色パネルの切り替え。
  ←/→ はファイル送りの専用のまま (シークにしない。記憶 `video-player-gestures-and-cdp-harness`)。実際の割り当ては `shortcutTable.test.ts` の中で F2c が決める。

### 3.4 ビルドの足場とライセンスの表示 (THIRD_PARTY)

**ソースから再ビルドできる形**で持つ。バイナリだけを置かない。

```
apps/fm-audio/
  engines.json            エンジンの表 (1 つの正本)。ツールチェーン (版と実行時の部品の表示)・上流 (URL・コミット・tarball の sha256・SPDX・著作権表示・ライセンス文のパス・パッチ)・エンジン (含む上流・成果物)
  <id>/wrapper.c          自前のラッパー (C/C++)・build.sh・Worker・Worklet。上流のソースは置かない
  patches/*.patch         上流へのパッチ (変更したことをライセンスの表示にも書く)
  licenses/<spdx>-<name>.txt   ライセンスの原文 (上流の tarball・ビルドのイメージの中のものと同じバイト)
  THIRD_PARTY_NOTICES.txt・notices.json   engines.json から作る表示 (生成物。コミットし、束にも入れる)
  fm-audio-assets.manifest.json  配る manifest (束 2 つ。最初の Release までここ。下)
scripts/fm-audio/
  fm_audio.py             取得・固定 (`pin`)・表示の生成 (`notices`)・束づくり (`assemble`)・検査 (`check`) の 1 つの道具
  build.sh                ビルド (docker の emsdk、版を固定)。上流のソースを engines.json の sha256 で確かめてから取る。`build.sh <id>…` で部分ビルド
  build-in-container.sh   コンテナの中の手順 (sha256 を検めてから展開・パッチ・エンジンごとの build.sh)
  csp-probe.mjs           CSP の実測
apps/frontend-web/public/libs/fm-audio/   成果物 (束で配る。下)
apps/fm-audio/sources/                    ソースの束 (リポジトリと同じ配置の木。展開した場所で scripts/fm-audio/build.sh が通る)
```

- **ビルドの環境**: この機械に `emcc` は無い。`emsdk` は LXD のコンテナ (または docker) の中に**版を固定**して入れる (参考: 98fmplayer-webasm は Emscripten 4.0.10・CMake 3.20+)。`build.sh` が 1 本で作る。重いコマンドは `flock` + `systemd-run --user --scope -p MemoryMax=9G` の下で流す (記憶 `heavy-commands-oom-guard`)。
- **成果物の配り方**: `public/libs/fm-audio/` の下の `.wasm`・Worker・Worklet・`THIRD_PARTY_NOTICES.txt`・`notices.json` を**束** (`fm-audio.tar.gz`) にし、ソースの束 (`fm-audio-sources.tar.gz`) と一緒に別の manifest `fm-audio-assets.manifest.json` に載せる (`scripts/assets-dist.py` の 1 つの道具、docs/assets-distribution.md)。`web-assets.manifest.json` に足さなかった理由は 2 つ: pack が EmulatorJS (300 MB) を固め直すこと、束とソースの束を同じ Release に置くこと。最初の Release までは `apps/fm-audio/` に置く (直下に置くとセットアップが取りにいく。docs/fm-audio.md)。
  理由: 系統が増えるとバイナリの再ビルドのたびに git の履歴が膨らむ。chiptune3 (1.5 MB) は git にあるが、ここは複数の系統と再ビルドがあるので束にする。Worker と Worklet は成果物ではなく**ソース (TS) が正本**で、ビルドの段で束に入れる。
- **ソースの提供** (GPL・LGPL の義務を満たす): 使った上流のソース (固定したコミットの tarball) と自前のパッチと `build.sh` を、同じ Release に**ソースの資産**として置く (`fm-audio-sources.tar.gz`。リポジトリと同じ配置の木で、展開した場所で `scripts/fm-audio/build.sh` が同じバイトの WASM を作る)。画面のライセンス欄 (`notices.json`) からその Release へのリンクを出す。
- **画面の表示**: ビューアの「このプレイヤーについて」(情報パネルの 1 欄) が、今開いているエンジンの**名前・ライセンス・著作権表示・ソースの入手先・RAG-System の側の変更の有無**を `notices.json` から出す。全体の `THIRD_PARTY_NOTICES.txt` へのリンクも付ける。
- **番人**: ①`engines.json` の全エンジンに、ライセンスの原文・著作権表示・上流のコミット・sha256 がある ②束の中の各 WASM に対応する行がある ③`fm_audio.py notices --check` と `check` で生成物が正本と一致 (Emscripten の実行時の部品の表示を含む) ④成果物に `eval(`・`new Function` が無い ⑤**成果物に、リポジトリの外の ROM の表 (libvgm の `fmopn_2608rom.h` の表など) が入っていない** (§3.5)。
- **全部の WASM に入る Emscripten の実行時の部品** (グルー JS・emmalloc・libc の自前の部分: MIT OR NCSA、musl: MIT、libc++・libc++abi・compiler-rt: Apache-2.0 WITH LLVM-exception) は、`engines.json` の `toolchain.runtime` に原文と sha256 を持ち、表示に載せる (F0 の確かめ: `-Wl,-Map` で、今のビルドが libc・libc++・libc++abi・libemmalloc・compiler-rt の各 1 部分を取り込むことを見た。エンジンが使う関数が増えれば取り込む部分も増えるので、確かめずに全部を入るものとして載せる)。
- ライセンスの混ざり (調査 §3 の表): PMD/FMP の WASM は BSD-2 (98fmplayer・libopna) + 再サンプルのライブラリ (F0 で版を固定して原文を確かめる。libsamplerate は BSD-2 のはず)。**F2b で再サンプルはブラウザに任せたので、今は入れていない** (§3.2。Worker の中の再サンプルに替えるときにこの行が効く)。libvgm はコアごとに GPL-2+・LGPL-2.1・BSD-3・MIT が混ざるので、WASM の全体は**GPL として表示**する。mdxmini は GPL-2。GME は LGPL-2.1 (MAME の YM2612 を選ぶと GPL)。libkss は ISC。
  **fmgen (独自条件: フリーソフト限定・商用の合意が要る・改変禁止) と PMDWin 系、AGPL の pmdmini-rs、CC BY-NC-SA の Open MUCOM88 は、原則として入れない** (調査 §3・§4、F9)。

### 3.5 YM2608 のリズム (自作サンプル)

実機の ROM は同梱しない・持ち込みも要求しない (利用者の決め 3)。

**採る形** (利用者に確認するのは §9 の 3 点):

| 選択 | 案 | 採用 | 理由 |
| --- | --- | --- | --- |
| 作り方 | 合成 (純粋な波形の計算: バスドラムは周波数が下がるサイン波、スネアはノイズ + 短いトーン、ハット・シンバルは帯域をしぼったノイズ、タム・リムショットは減衰するサインとクリック) / 録音 | **合成** | 再現できる (スクリプトが正本)。権利が自作で明らか。録音は録る環境と権利を毎回示す必要が出る |
| 形 | ROM 互換の 8192 バイトのイメージ (ADPCM-A にエンコード) / チップの外でサンプルを混ぜる | **ROM 互換のイメージ** (ymfm の読み出しの口 `ymfm_external_read` の区間に合わせる) | ROM を読む実装 (libopna・ymfm・libvgm の MAME core) が**同じ道**で鳴る。実機の ROM を置いたときの置き換えも同じ道になる。区間の長さが足りない音は F4 で測って、サンプルの長さを区間に合わせる |
| ライセンス | CC0 | **CC0** | 合成のスクリプトとイメージを同じ場所に置き、`engines.json` と別の表 (`assets` の行) に載せる |
| 任意の実機 ROM | 認めない / 曲と同じフォルダの `ym2608_adpcm_rom.bin` / 設定の画面でアップロード | **曲と同じフォルダの `ym2608_adpcm_rom.bin` を `relative` API で引く (ちょうど 8192 バイトのときだけ)** | サーバーに保存せず・設定も増やさず・配布もしない。持ち込みは**任意**で、無くても全部鳴る。使っているときは画面に「利用者が置いた ROM を使用中」と出す |

- 画面の表示: 曲がリズムのパートを使うとき (`.m2` など)、ビューアに「リズム音源は実機と異なる代替サンプルで鳴っています」と出す (ROM を置いたときは出さない)。`docs/` の説明 (docs/frontend-preview.md の該当節) にも書く。**原音に近くない**ことを隠さない。
- libvgm の YM2608 (MAME の `fmopn.c`) は ROM の表を**ソースに埋め込んでいる** (§5.1)。**そのままでは取り込まない**。ビルドのパッチで表を自作のイメージに差し替える (F5)。成果物の検査 (§3.4 の⑤) で守る。
- ADPCM-B (PCM) の実機との差は、確立した答えが無い (§5.1)。画面に出さず、F2e の聞き比べの記録に書く。
- **F4 で確かめた端の扱い (2026-11-14)**: ymfm と libopna は同じ 6 つの区間の始まりを持つが、**端の扱いが違う** (ymfm は区間の最後の 1 バイトも読み、libopna は読まない)。そこで**区間の全部をエンコードし、最後を 0 に落とす**ことにした (どちらのエンジンでも切れ目で鳴らない)。TOM と RIM を BD〜HH の 2 倍遅く回すことは、ymfm と libopna で一致する。
- **F4 の食い違い (2026-11-14)**: 上の表の「`assets` の行」は、`engines.json` では**表の名前を `samples` にした** (エンジンの行に `assets` (Worker などのファイル) がすでにあり、同じ語が 2 つの意味になるため)。**CC0 は方針の案で、2026-11-14 に利用者が「リズムの代替サンプルを CC0 で宣言してよい」と確認した** (記録 fm-music-viewer-f4-2026-11-14.md)。

### 3.6 付属ファイル

PMD の `.ppc` `.p86` `.pzi` `.pps`、FMP の `.pvi` `.pzi`、MDX の `.pdx` は、曲のヘッダが**名前で指す**。同じフォルダから `Viewers/Common/siblings.ts` の `createAssetResolver` が `relative` API で引く (docs/AI/plan/done/viewer-relative-asset-resolution-2026-09-21.md)。

- 名前は曲が持つ (エンジンの `companions(head)`)。**ファイル名だけ** (`/` `\` `..` を含むものは取りに行かず、「不正な付属名」として表示する)。曲のヘッダは信用しないデータなので、`..` を許す API の側ではなく**呼び手が絞る**。
- 大文字小文字: PMD・MXDRV の実ファイルは大文字が多い。`relative` の名前の一致が大文字小文字を区別するかは**未確認** (§8 の実測)。区別するなら、名前そのまま → 大文字 → 小文字 → 曲と同じ基底名 + 拡張子の順に試す (pmdmini-rs と foo_input_pmd は無視して読む)。
- 付属が無いとき: 曲は鳴らす (鳴らない音があること) + 「付属ファイル X が見つかりません」を出す。共有リンクが単体のファイルのときは隣が取れない旨を出す (§7.1 の既存の規約)。
- 付属のバンクだけを開いたとき (`.ppc` など) は、このビューアでは**開かない** (拡張子を claim しない: §4)。

### 3.7 楽器 (音色) の表示と画面の構成

画面 (広い幅):

```
┌ 曲の情報: 曲名 / 作曲者 / 編曲者 / メモ (CP932 を TextDecoder)  チップ・ループ・付属ファイル ┐
├ 送り: ▶⏸■  シーク  ループ回数  音量  (dev: 「再生には HTTPS が要る」+ 無音で進める)         ┤
├ チャンネル (FMDSP の配置): FM1-6 / SSG1-3 / リズム / ADPCM / PPZ1-8 (形式で変わる)         ┤
│  行: [ミュート] [ソロ] 名前 | レベルのメーター | 鍵盤 (10ch) | キー | 音色 # | 音量 | ゲート | デチューン │
├ スペクトラム (AnalyserNode)  ┬ 音色パネル                                                       │
│                              │  選んだチャンネルの今の音色: アルゴリズムの図 + 4 オペレータの表      │
│                              │  (AR DR SR RR SL TL KS ML DT AM と FB/ALG)・MML の 1 行 (コピー)   │
│                              │  曲の音色の一覧 (番号・使っているチャンネル)・`.opm` で保存         │
└──────────────────────────────┴──────────────────────────────────────────────────────────────────┘
```

- **音色の出どころ** (調査 §6): PMD・FMP は曲のファイルの音色表 (**番号つき**) と、動作中は**エミュレート中のチップのレジスタ** (`tonedata_from_opna` の考え方: 6ch × 4 スロットの AR/DR/SR/RR/SL/TL/KS/ML/DT と FB/ALG。AMS はハード LFO を実装したとき意味が出る)。
  PMD の外部音色 (`data[0] == 0x18`) は 98fmplayer が未対応 (`TODO: external tone`)。F2e で扱いを決める (パッチか、音色が外にあることの表示か)。
  VGM・S98・GYM・DRO・MDX・KSS(OPLL) は**レジスタから再構成**し、聴いた順に重複を除いて一覧にする (`vgm2opm` と同じ考え方)。
- **チップごとの列** (`toneSchema`): OPN/OPNA = 上の表。OPM = 同じ 4 オペレータ + PMS/AMS・DT2。OPL = AM VIB EG KSR MULT KSL TL AR DR SL RR WS + FB/CNT。OPLL = 組み込み音色の番号 + 1 つのカスタム音色の 8 レジスタ。SSG = エンベロープ・ミキサ・ノイズ。PCM チャンネル = 名前。GME の NSF・SPC などはチップの音色を持たないので**表を出さず**、チャンネルの名前とレベルだけ (表の「なし」)。
- アルゴリズムの図は 8 通りの SVG (色はテーマのトークン)。表は `.vw-table`、配置は `.vw-*` の語彙 (記憶 `viewer-style-vocabulary`)。レベルメーター・鍵盤・スペクトラムの Canvas の色は `palette.ts` だけ。スマホは音色パネルを引き出し (`ViewerPanel` の `covers: 'parent'`) にして縦に積む。
- 出力: 音色の MML の 1 行 (PMD・FMP・VOPM の形) のコピーと、`.opm` (VOPM のテキスト) の保存。形式は調査 §6.1。
- 出さないもの: FMDSP が出さない (音色パラメータの表示) は**足す**。FMDSP が持つが、ここで要らないもの (フロッピーの選曲の画面) は作らない。曲の選択は既存のファイル一覧と ←/→ のファイル送り。

## 4. 拡張子の扱い

調査 §2 の表に、RAG-System の実物 (`fileExtensions.ts` の `FILE_KIND_EXTENSIONS`・`media_types::FORMATS`・`ROM_SYSTEMS`) を突き合わせた結果 (2026-11-14 に grep)。

- **RAG-System の拡張子の表に 2 つの kind を足す** (`apps/frontend-web/src/utils/fileExtensions.ts`。持ち主は RAG-System): `fmMusic` (専有: ほかの形式と競合しない拡張子) と `fmMusicShared` (共有: 内容で見分けてから claim する)。1 回の変更で、**実装の予定がある全部の拡張子**を入れる (段ごとに表を直さない)。
  実装前の拡張子は §3.1 のとおり**ビューアの表が通さない**ので、画面は変わらない。`fileIconRules.ts` (kind → アイコン) と、`fileUtils.ts` の `isFmMusicFile` も要る。
- **ほかのリポジトリへの変更・Release・利用者の許可は要らない** (F1)。表と述語は同じリポジトリの中にあり、`fileExtensions.test.ts` (拡張子の重複) が同じ変更で走る。前提は、表が RAG-System に戻っていること (AI-Router の `ui-kit-dissolution-2026-11-14.md` の U4a。済み)。

| 拡張子 | 扱い | 理由 |
| --- | --- | --- |
| `.m26` `.m86` | **専有** (`fmMusic`。PMD か PLAY6 かが資料で食い違う (§2.1) が、F2a で FMP の系と確かめた: F3 の FMP の行が受ける) | 競合なし |
| **`.m2` `.mz`** | **共有** (`fmMusicShared`)。`.m` と同じ `sniff` (PMD の構造) が通ったときだけ PMD として取る。MC は `.m2` `.mz` にも `.m` と同じヘッダを出すので取りこぼしは無い | **F2d のレビューで直した (2026-11-14)**: `.m2` は **Macaulay2 のソース**の実在の拡張子で、専有にすると、そのテキストが FM ビューアの「形式として読めませんでした」で開けなくなった (F1 の「競合なし」の見落とし)。`.mz` も PMD 専用とは言い切れない |
| **`.m`** | **共有** (`fmMusicShared`)。`sniff` が「PMD の構造」(先頭 1 バイトがチップ種で、続く 2 バイトのアドレスが範囲に収まる並び。98fmplayer の `pmd_data_init` の検査を TS に移す) のときだけ通す。通らなければ、今のとおりテキストで開く | `.m` は MATLAB/Objective-C のテキストでもある。ASCII のテキストは先頭が 0 や 1 でないので誤判定は小さい。**誤判定と取りこぼしを F2d で実ファイルの束で測る** (§8) |
| `.opi` `.ovi` `.ozi` | 専有 (FMP) | 競合なし |
| **`.mdx`** | **共有**。`sniff` は MXDRV のヘッダ (曲名のあと `0D 0A 1A`、PDX 名、`\0`、続くオフセット表) | `.mdx` は MDX (Markdown + JSX) のテキストでもある。テキストに 0x1A の並びは出ないので強い。F6 |
| **`.dmf`** | **共有** (F10 まで claim しない)。DefleMask と X-Tracker の DMF が競合し、トラッカーの行 (libopenmpt) は `sniff` を持たず無条件に取る。F10 で**両方の行に `sniff` を持たせる** (X-Tracker は `DDMF`、DefleMask は zlib の先頭か `.DelekDefleMask.`) | 先に FM 側だけ足すと X-Tracker の DMF を奪う |
| `.vgm` `.vgz` `.s98` `.gym` `.dro` `.xgm` | 専有 | 競合なし。`.vgz` は gzip だが `isGzipFile` は `.gz` だけ |
| `.kss` `.mgs` `.mpk` `.mbm` `.opx` | 専有 | 競合なし。`.bgm` だけは**共有** (汎用の拡張子。F7 で MSX の判定を `sniff` にできるか確かめ、できなければ claim しない) |
| `.nsf` `.nsfe` `.hes` `.gbs` `.spc` `.ay` `.sap` | 専有 | 競合なし (`.gbs` は `ROM_SYSTEMS` に無い。`ROM_SYSTEMS` の拡張子との重複は無いことを grep で確かめた) |
| `.mub` `.mnd` `.nrd` | 専有 (F9 で実装するときだけ) | 競合なし |
| `.fur` | 専有 (F10) | 競合なし |
| 音色ファイル `.opm` `.tfi` `.dmp` `.y12` `.syx` (DX7 の 32 ボイス) | `.opm` `.tfi` `.dmp` `.y12` は専有 (F11)。**`.syx` は共有** (先頭 `F0 43 0n 09 20 00`・**`n` はチャンネルで任意**・上位 4 ビットは 0。ここを `F0 43 00 09` と書いたのは誤り (チャンネル 1 だけに当たる): 2026-11-15 に F14a で `F0 43 0n` の `09`・`00`・`04` に直した。長さは 4104 を条件にしない: メッセージが連なるファイルがある)。`.ins` `.bnk` は**claim しない** | `.ins` `.bnk` は他の形式 (AdLib・MIDI の音色など) でも使われる |
| **`.pmd`** | **claim しない** | **MikuMikuDance のモデル** (拡張子の表の `pmx` の kind に既にある `pmx`/`pmd`、バックエンドも `application/x-mmd-model`)。FM の PMD の曲は `.m` `.m2` `.mz` で、`.pmd` ではない (調査の表にも無い) |
| **`.pps`** | **claim しない** | Office の `documents` (スライドショー) が持つ。PMD の `.pps` (SSG の PCM バンク) は曲ではなく**付属のデータ**で、単体で開く要が無い |
| **`.imf`** | **claim しない** (行わない) | トラッカーの IMF (Imago Orpheus、libopenmpt) と競合し、id Software の IMF (OPL のログ) には**ヘッダの署名が無い** (type 0 は先頭が長さ 0)。見分ける根拠が弱い。OPL のログは DRO が担う |
| `.ppc` `.p86` `.pzi` `.pvi` `.pdx` `.mwi` `.owi` `.pwi` | **claim しない** | 曲が名前で指す付属のデータ (§3.6)。PCM バンクを一覧して聴くビューアは、この方針の範囲に入れない |
| `.muc` | claim しない (今のテキストのまま) | MUCOM88 の MML のソース (テキスト)。コンパイル済みの `.mub` を F9 で扱う |

バックエンドの `media_types::FORMATS` (F12): 専有・共有で claim した拡張子に行を足す。**`convert()` は付けない** (ffmpeg の libgme は FM の細部と PMD・MDX・S98 を鳴らさず、サーバーの音とビューアの音が食い違うだけになる)。
`Kind::Audio` のままだと `thumb()` (カバーアート) と `av_kind()` (索引・メディアのジョブ) に入る。使い手を F12 の最初に `grep` し、**新しい `Kind` (演奏データ) を足すか、`audio` の印で足りるか**を決める。
曲名・作曲者・コメントは、ヘッダだけを読む**小さなパーサ** (Rust、境界検査つき、PMD のコメントは Shift_JIS) をコアに書き、メタデータのワーカーが rich metadata に載せる (GET は `{state}`)。外部の crate は足さない (PMD・FMP・S98・MDX・MUB の crate は無い。調査 §4)。
サムネイルは作らない (FileIcon のまま)。全文検索は曲名・作曲者・メモの文字列だけ。パーサに渡す入力は信用しないので、F12 は ★ (境界検査・長さの上限・ファイルを壊した入力の試験)。

## 5. 段 (進捗表)

**状態の欄は、1 件直して検証が通ってから ✅ を付ける。先に書かない。**
★ = 重い判断 (ライセンス・セキュリティ・CSP・利用者の許可) を含み、**レビュー役を付ける**段。
実装は**各段を別の子に渡す**。各段の「子に渡す指示の骨子」は §6。

| 段 | 内容 | 依存 | ★ | 状態 |
| --- | --- | --- | --- | --- |
| F0 | ビルドの足場: `emsdk` のビルド (docker・版固定)・`engines.json`・`fm_audio.py` (`notices` ほか)・束 (`fm-audio.tar.gz`) とソースの束 (`fm-audio-sources.tar.gz`) と `fm-audio-assets.manifest.json`・**CSP と Worklet の実測用の小さな試験用の WASM** (音を 1 つ出す) | なし | ★  ✅ 2026-11-14 (RAG-System `0d0b1bf8`。レビュー役の指摘 A1〜A7 を直した。試験 112 件・CSP の実測 13 項目・同じバイトでの再現・ソースの束の単独の再ビルドを確かめた。記録は `fm-music-viewer-f0-2026-11-14.md`) |
| F1 | RAG-System の拡張子の表 (`utils/fileExtensions.ts`) に kind (`fmMusic` `fmMusicShared`) と拡張子を足す。`isFmMusicFile` (`utils/fileUtils.ts`)・`fileIconRules.ts`。★ を外した: ほかのリポジトリも Release も利用者の許可も無くなり、ライセンス・セキュリティ・CSP の判断を含まない (claim する拡張子の確認 (§10.2 の 8) は F1 の前に済ませる) | U4a (AI-Router の `ui-kit-dissolution-2026-11-14.md`。済み) |  | ✅ 2026-11-14 (拡張子 `fmMusic` 32・`fmMusicShared` 3 を足した。vitest 1,874 件・変異 7 件で落ちることを確認。記録は `fm-music-viewer-f1-2026-11-14.md`) |
| F4 | リズムの代替サンプル: 合成スクリプト・ROM 互換イメージ (CC0)・任意の `ym2608_adpcm_rom.bin` の置き換えの口・画面の注記 | F0 | ★ | ✅ 2026-11-14 (RAG-System `13df3c9e`・PMD の出どころの表示 `00852162`。レビュー役の指摘 P1〜P9 を直した。Python 64・Node 40・変異 61 件が落ちる (残り 1 件は聞こえ方の味付け)・ymfm でも自作デコーダと全サンプル一致・再ビルドが同じバイト・ASan+UBSan の fuzz でエラー 0。**CC0 の宣言は 2026-11-14 に利用者が確認した (Release に載せてよい)**。6 音の聴き取りは F13。記録は `fm-music-viewer-f4-2026-11-14.md`) |
| F2 | PMD (§6 で 5 つに分ける)。F2a 98fmplayer のコアのラッパー・状態 API・再サンプル・オフラインの進め ・F2b 再生の骨組み (Worker / Worklet / `PlaybackAnchor` / 無音の時計 / secure context) ・F2c 画面 (FMDSP 風・音色パネル・ミュート/ソロ・キー・i18n・テーマ) ・F2d 付属ファイルと `Registry.tsx` の行 (`.m` の `sniff`) ・F2e チップの選び (libopna と ymfm の比較・LFO/SSG-EG・ADPCM) と PMD の欠け (PPS・P86・PPZ8・外部音色) | F0, F1, F4 | ★ (F2a・F2b・F2e) | F2a〜F2d は ✅ (下の各行)・F2e-1 ✅ (`6ff675f2`)・F2e-3 ✅ (`0fe6122f`)。**F2e-2 (PMD の欠け) は → remaining** ([../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md) の F2e-2) |
| F2a | 98fmplayer のラッパー (C)・`fmdriver_work` の状態・`tonedata_*`・再サンプル・`renderTo`・ゴールデンの PCM | F0 | ★| ✅ 2026-11-14 (RAG-System `916c95ff`。レビュー役の指摘 (実時間の上限・text の cap・失敗した PVI の書き戻し・out の境界) を直した。Node 50・Python 25・fuzz 約 7 万件でエラー 0。**`pmd_ssgeff.h` と PMD ドライバ全体の権利は未確定** (利用者の判断: 配布条件を調べてから進める)。記録は `fm-music-viewer-f2a-2026-11-14.md`) |
| F2b | Worker / AudioWorklet / MessageChannel / `epoch` / `PlaybackAnchor` の共有化 / 無音の仮の時計 / dev の表示 | F0, F2a | ★ | ✅ 2026-11-14 (RAG-System `c2cd3019`。レビュー役の指摘 A1〜A8 と試験の穴を直した。vitest 2,001 件・変異 66 件中 64 件が落ち (残り 2 件は等価)・実ブラウザ `player-probe` 76/76。**Safari/iOS の 55467 Hz・`resume()` の自動再生規則・エンジン URL の版・CI の `ensure` は F2c 以降**。記録は `fm-music-viewer-f2b-2026-11-14.md`) |
| F2c | 画面 (§3.7)・`palette.ts`・i18n (`preview.fmMusic.*`)・テーマ・スマホ・ショートカット・`.vw-*` | F2a, F2b |  | ✅ 2026-11-14 (RAG-System `585b7a9b`・`7ef15b8a`・レビュー役の指摘を直した `3fefc393`。vitest 257 ファイル・2,221 件・変異 34+65 件が落ちる・実ブラウザ `viewer-probe` 160/160・`player-probe` 76/76。リズム ROM はページが検めてから渡す。フォントは東雲の原文 (Public Domain) を確かめたうえで使わず自前の 5×7。**「このプレイヤーについて」の欄は未実装で F2d の ✅ の条件**。記録は `fm-music-viewer-f2c-2026-11-14.md`) |
| F2d | `fmEngines.ts` のレジストリ・`Registry.tsx` の 1 行・`companions` と `relative` API・`.m` の `sniff`・付属が無いときの表示 | F1, F2a |  | ✅ 2026-11-14 (RAG-System `ce2d8ec9`・レビュー役の指摘を直した `575da62d`。vitest 266 ファイル・2,388 件・変異 84+35 件が落ちる・`source-probe`・`viewer-probe` 160/160・`player-probe` 76/76。`.m` の sniff は MC のソースで裏付け (取りこぼすのは OPL と FM Towns 版だけ)。**`.m2`・`.mz` は Macaulay2 のソースと衝突するので共有に直した**。付属ファイル・利用者のリズム ROM・「このプレイヤーについて」の欄を実装。記録は `fm-music-viewer-f2d-2026-11-14.md`) |
| F2e | チップの選び: libopna (BSD-2) と ymfm (BSD-3) の**同じレジスタ列での比較**・LFO/SSG-EG の有無・SSG の作り方・PMD の欠けのパッチ (PPS・P86・PPZ8・外部音色)。比べた結果で**採るチップの核を決める** (決めるまでは libopna) | F2a, F4 | ★ | F2e-1 済み (比較の道具と測定・コミット済み: 記録 `fm-music-viewer-f2e1-2026-11-14.md`・事実 `fm-chip-cores-2026-11-15.md`)。**核の選びは方針 `fm-chip-core-choice-2026-11-15.md` で親が決める**。F2e-2 (PMD の欠け) は未。**F2e-3 (ymfm の核・既定ハイブリッド・実行時に選べる): 済み (コミット 0fe6122f。✅ は親が付ける)** (記録 `fm-music-viewer-f2e3-2026-11-15.md`) ✅ 2026-11-15 F2e-1 (`6ff675f2`)・F2e-3 (`0fe6122f`) 。**F2e-2 は → remaining** (調べた結果: PPZ8 は欠けていない・PPS・P86・外部音色が欠けている。[../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md)) |
| F3 | FMP (`.opi` `.ovi` `.ozi`・`.pvi`/`.pzi`)。F2 のエンジンの行を足すだけ。FM 25 バイト・SSG 6 バイトの音色表 | F2 | ★ | ✅ 2026-11-15 **F3: 実装済み・レビュー済み (コミット `e234ddb2`)。耳の確認は F13** (別の WASM `fmp.wasm`・PMD と共有するソースは `apps/fm-audio/common/`・libopna の核は参照の実装の FMP/PLAY6 の WAV と 1 バイトも違わない・記録 `fm-music-viewer-f3-2026-11-15.md`) |
| F5 | VGM/VGZ・S98・GYM・DRO (libvgm): コアを**チップごとに選ぶ** (OPN2→Nuked など。原音に近い順)・**YM2608 の ROM の表を自作のイメージに差し替えるパッチ**・レジスタから音色の再構成・`.vgz` の展開 | F0, F1, F4 | ★ | **→ remaining** ([../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md) の F5。libvgm は使わず自前で書く決め・止まっている理由もそこ) |
| F6 | MDX (`.mdx` + `.pdx`、mdxmini): `sniff`・PDX の付属・OPM の音色の再構成・YM2151 のコアの比較 (mdxmini 自前と Nuked-OPM) | F2 | ★ | ✅ 2026-11-15 (`878dde00`。耳の確認は F13) — 以前の記述: **F6: 実装済み・コミットは写しで済み (コミット ID は親が取り込むときに書く)・耳の確認は F13。✅ は親が付ける** (別の WASM `mdx.wasm`・**YM2151 は Nuked-OPM だけ: mdxmini の核は `ym2151.c` (MAME 2002 年の版) のライセンスが確かめられず外した (利用者の判断 2026-11-15)**・ドライバとミキサーは参照の実装 (固定した mdxmini + 2 行) と 1 バイトも違わない・実ブラウザで実時間の約 5 倍・**固定した tarball が `ym2151.c` を含んだままなのは親の判断待ち**・記録 `fm-music-viewer-f6-2026-11-15.md`) |
| F7 | KSS ほか MSX (libkss、ISC): `.kss` `.mgs` `.mpk` `.mbm` `.opx`・`.bgm` の `sniff` の可否・OPLL の音色 | F2 | ★ | ✅ 2026-11-15 (`8b4b24d9`・`0e55efe9`。耳の確認は F13) — 以前の記述: 実装済み・コミット待ち (✅ は親が付ける): **別の WASM `kss.wasm`・PCM はパッチ無しのネイティブの libkss と 1 バイトも違わない・`.bgm` の `sniff` はできる (libkss の判定を移して C と差 0)・OPLL/OPL の音色はレジスタから再構成・fuzz 各 850 件を 5 つの種で 0・変異 5 件・穴 14 件 (記録 `fm-music-viewer-f7-2026-11-15.md`)。ライセンスの判断が要る所: kss-drivers (MGSDRV ほか。配布条件が見つからない) を同梱していない — `.kss` 以外は未 claim (`KSS_DRIVERS_BUNDLED`)。耳の確認は F13** |
| F8 | GME 系 (NSF/NSFE/HES/SPC/GBS/AY/SAP): 音色の表は出さず、チャンネルの表とメーター・鍵盤 | F2 |  | **→ remaining** ([../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md) の F8) |
| F9 | MUCOM88・FMP7・MNDRV/NRD: **ライセンスの判断が先** (Open MUCOM88 は CC BY-NC-SA で、GPL 系の許しの外。kuma4649 の C# 移植は GPL-3 で WASM にしにくい) | F2, F5 | ★ | **→ remaining** ([../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md) の F9。MUCOM88 の `.muc` は F14c で済み) |
| F10 | Furnace `.fur` と DefleMask `.dmf`: **まず実現性を測る** (`furnace` のエンジンを GUI 抜きでビルドできるか。公開された Web 版・ライブラリは見つからない)。測って無理なら「行わない」と理由を書いて閉じる。`.dmf` は両方の行に `sniff` を持たせる | F2, F5 | ★ | **→ remaining** ([../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md) の F10) |
| F11 | 音色ファイルのビューア (`.opm` `.tfi` `.dmp` `.y12` と DX7 の `.syx`): 表示だけ (試聴は任意)。`ym-voice` の考え方 (ISC) と vgm2x の表 | F2c |  | **`.syx` の部分は F14a が 6op・4op の表示と試聴まで実装済み・コミット待ち** ([fm-music-viewer-f14a-2026-11-15.md](../../prs/fm-music-viewer-f14a-2026-11-15.md))。`.opm` `.tfi` `.dmp` `.y12` は未着手 ✅ **`.syx` は F14a で済み (`ad6c626f`)**。`.opm` `.tfi` `.dmp` `.y12` は **→ remaining** ([../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md) の F11) |
| F12 | バックエンド: `FORMATS` の行・`Kind` の判断・ヘッダのパーサ (曲名・作曲者・メモ。Shift_JIS)・rich metadata・サムネイルなし | F1 | ★ | **F12 (PMD のタグ・拡張子の行): 実装済み・コミット待ち** (新しい `Kind::Song`・記録 `fm-music-viewer-f12-2026-11-15.md`) ✅ 2026-11-15 (RAG-System `7714f679`。`Kind::Song` を足し (音声のまま ffmpeg・Whisper に渡さない)・専有 30 行と共有 3 行 (`.m`・`.m2`・`.mz`) の拡張子・PMD の曲名/作曲者/編曲者/メモのタグ (先頭 64 KiB・上限つき・ファズ約 99 万件でパニック 0)。サイドバーに曲名を出すのは F13。記録は `fm-music-viewer-f12-2026-11-15.md`) **PMD の分は ✅ (上)。サーバー側の残り (`.mdx` の行と曲名・`.kss` の `.mgs` 以外・`.bgm` の sniff・`fmSongRows.test.ts` の `NOT_YET_SNIFFED`) は → remaining** ([../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md) の F12) |
| F13 | 試験と検証 (全体): 本番ビルドの CSP の下で開く・ゴールデンの PCM・壊したファイルの試験・CDP の画面検証・実機 (HTTPS) の聴き取りの手順・番人 (§3.4 の①〜⑤)・docs/frontend-preview.md の表と説明・`prs/` | F2〜(実装した最後の段) | ★ | **→ remaining** ([../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md) の F13。耳での聴き取りは利用者の仕事) |
| F14 | **互換プレビュー** (利用者の要望 2026-11-15): 原本のエンジン・ドライバを同梱できない/していない形式 (MUCOM88 `.mub`/`.muc`・KSS のドライバ集が要る `.mgs` `.mpk` `.mbm` `.opx` `.bgm`・FMP7・MNDRV/NRD・libvgm の形式のうち自前のプレイヤーでまだ足りないもの) を、**音は原本と違ってよい**ので、**自前で書く互換の再生** (公開された形式の仕様から。原本のドライバのコードを写さない・許諾の無いコードを使わない) か、**近似の再生** (MIDI 風の音への変換など) で、何らかの形でプレビューできるようにする。形式ごとに実現の道と見込み (実装の大きさ・音の近さ・権利) を調べて選ぶ。**`.sys` は何を指すか利用者に確かめる** | F5〜F9 | ★ | ✅ 2026-11-15 **済み**: F14a `.syx` (`ad6c626f`)・F14b `.mgs` (`0fe6a0de`)・F14c `.muc` (`043440a8`)。方針は [fm-compat-preview-2026-11-15.md](fm-compat-preview-2026-11-15.md)。FMP7・MNDRV/NRD・`.mub` は仕様も条件も見つからず対象外 (事実は [../open/fm-music-viewer-remaining-2026-11-15.md](../done/fm-music-viewer-remaining-2026-11-15.md) の F9)。耳の確認は F13。`.sys` が何を指すかは利用者に未確認で、remaining の「利用者にしかできないこと」に移した |

F2 は親の行で、F2a〜F2e の全部が ✅ になったら ✅ にする。F2 の中は上の順に並べず、依存の欄に従う。
F3・F5〜F8 は F2 のエンジンの契約 (§3.2) を満たす別の WASM を足す段で、画面は共通。**F9〜F11 は実現性・ライセンスの判断が結果を変える**ので、段の最初に**実測または確認を 1 回**して、行うか行わないかを決める (行わないときは、その理由をこの文書の先頭に足して `done/` へ分ける)。

## 6. 子に渡す指示の骨子

各段を別の子に渡すときの、3〜5 行の骨子。子は会話の文脈を知らないので、**この文書と調査を読ませる**。

- **F0**: `apps/fm-audio/` と `scripts/fm-audio/` を作る。LXD か docker の `emsdk` (版固定) で `build.sh` が試験用の WASM を作る。`engines.json`・`fm_audio.py` (`notices` の生成と `check`)・束とソースの束と `fm-audio-assets.manifest.json`。
  試験用の WASM を AudioWorklet・Worker で開き、**本番の CSP** (使い捨てのサーバー。記憶 `spa-csp-preview-frames`) の下で鳴る・`wasm-unsafe-eval` だけで足りる・`/libs/` のファイルの応答に CSP がどう付くか、を**実測して §8 に書く**。`-sDYNAMIC_EXECUTION=0` で `eval` が出ないことの検査も。
- **F1**: `apps/frontend-web/src/utils/fileExtensions.ts` に `fmMusic` と `fmMusicShared` を足し、`fileUtils.ts` に `isFmMusicFile` を足す。`fileIconRules.ts` (kind → アイコン) を更新し、`fileExtensions.test.ts` (拡張子の重複)・`registry.test.ts` の重複スナップショット・`unusedExports` を通す。`ROM_SYSTEMS`・`FORMATS` との重なりを grep で確かめる (§7)。ui-kit のリポジトリには触らない。Release は切らない。
- **F4**: リズム 6 音の合成スクリプト (決定的。乱数は固定の種)・ROM 互換 8192 バイトの生成 (区間は ymfm の読み出しの口と libopna の読みから合わせる)・CC0 の表示・`relative` で `ym2608_adpcm_rom.bin` を引く口 (8192 バイト以外は捨てる)。音の確認は耳 (HTTPS の局所のサーバー) とスペクトルの図で、原音に近くないことを文書に書く。
- **F2a**: 98fmplayer を固定したコミットで取り (BSD-2 の LICENSE と各サブディレクトリの表示を確かめる)、`fmdsp/` を**含めない**ラッパーを書く。状態 API・`tonedata_from_opna`・再サンプル (BSD のライブラリ)・`renderTo` (高速に進める速さを測る)・CC0 の曲でゴールデンの PCM。
- **F2b**: Worker から AudioWorklet へ MessageChannel で PCM を送る。`PlaybackAnchor` を `midiTiming.ts` から共有の場所へ出す (MIDI の挙動を変えない。`midiTiming` の試験を通す)。`isSecureContext` が偽のとき再生を出さず、無音の仮の時計で状態だけを進める。`epoch` で古いブロックを捨てる。
- **F2c**: §3.7 の画面。`.vw-*` の語彙・`palette.ts`・`useModalLayer`/`ShortcutModalScope` の規約・`src/shortcuts/` のレジストリ・i18n の ja/en・スマホの引き出し。ミュートに `aria-pressed`・`aria-label`+`title` (`controlNames.test.ts`)。dev では無音で進める状態の画面を撮る。
- **F2d**: `fmEngines.ts`・`Registry.tsx` の 1 行 (`id: 'fm-music'`・`extensions` は拡張子の表の kind から)・`companions(head)` の名前の絞り (§3.6)・`.m` の `sniff` を実ファイルの束で測る (誤判定・取りこぼし)。`relative` の大文字小文字を実測する。
- **F2e**: 同じレジスタ列 (98fmplayer が書き出す S98) を libopna と ymfm に流し、LFO・SSG-EG・SSG・FM の出力を数値 (スペクトル・包絡) と耳で比べる。PMDWin の fmgen 系や QuuBee を**基準の聞き比べにだけ**使う (同梱しない)。測った事実は `research/open/` の別の文書に書き (§7)、その結果でこの方針の §8 と §5 を直して、採るコアを決める。パッチは PPS・P86 から。
- **F3**: FMP の曲 (CC0 のもの) でゴールデンの PCM。エンジンの行 `fmp`・`.opi/.ovi/.ozi` と `.pvi/.pzi` の付属。FMP7 は対象外 (F9)。
- **F5**: libvgm を固定したコミットで取り、**コアをチップごとに選んで表にする** (§3 のライセンスを `engines.json` に)。`fmopn_2608rom.h` の表を自作のイメージに差し替えるパッチを書き、成果物の検査 (⑤) を通す。S98 の文字列は Shift_JIS。`.vgz` は `DecompressionStream` か zlib かを測って決める。
- **F6・F7・F8**: それぞれ mdxmini (GPL-2)・libkss (ISC・`kss-drivers` は別)・GME (LGPL-2.1) を固定したコミットで取り、ラッパー・`sniff`・`companions`・状態を契約に合わせる。F6 は YM2151 のコアを Nuked-OPM と比べる。ライセンス原文は `engines.json` に取り込む。
- **F9**: 最初の 1 回は**判断の文書** (どのドライバをどのライセンスで取るか。NC-SA は許されるのか)。親に止まって利用者の確認を待ち、取れたものだけを F2 の契約で足す。取れないものは理由を書いて「行わない」。
- **F10**: Furnace のエンジンだけを GUI 抜きで Emscripten のビルドにできるかを**測る** (CMake の分岐・ImGui への依存・サイズ)。無理なら理由を書いて閉じる。できれば `.fur`・`.dmf` をエンジンの行として足し、`.dmf` は X-Tracker 側の行にも `sniff` を足す。
- **F11**: 音色ファイルのパーサ (TS・境界検査)・表示 (§3.7 の音色の表を再利用)。`.syx` の `sniff`。試聴は F2e で選んだチップの核を使えるときだけ。
- **F12**: `media_types.rs` の `FORMATS` の行・`av_kind` などの使い手の調査から `Kind` を決める・ヘッダのパーサ (バイト列を信用しない・長さの上限・壊した入力の試験)・メタデータのワーカーとの接続。`encoding_rs` が既にあるかを先に確かめる (無ければ自前の Shift_JIS の表を足さず、デコードは画面の側だけにする)。
- **F13**: 本番ビルドを使い捨てのサーバーで開いて各エンジンの再生・CSP・`relative` を確かめる。ゴールデンの PCM の更新手順・fuzz・CDP (`localhost` は secure context なので音の経路も開ける。記憶 `dev-app-isolated-cdp-check`)・番人の追加・docs の更新・`prs/` を書く。

## 7. 画面・コード・文書の規約 (守ること)

- コードのコメントから文書を指すときは**ファイル名だけ** (`fm-music-viewer-2026-11-14.md`)。パスは書かない。
- 1 段直して検証が通るごとに、この文書の §5 の表に ✅ を付ける。進捗は先書きしない。実装した段の記録は `prs/` に 1 つずつ書き、文書は同じコミットで push する。
- 段を終えたあと、**調査の新しい事実** (測った速さ・見つかった実ファイルの性質など) は調査の追記ではなく、`research/open/` に別の文書として書く (調査は事実、方針は判断)。この方針の判断が変わったら、この文書を直し、変えた理由を §8 か本文に 1 行残す。
- 全部の段が ✅ になったら `plan/done/` へ移す。「行わない」と決めた段 (F9〜F11 など) は、表の状態に「行わない」と書き、この文書の先頭に理由を足す (✅ ではなく「行わない」で表の全項目が埋まれば `done/` へ移せる)。一部だけ済んで残りを続けるときは、CLAUDE.md の規約どおり分ける (済んだ側が元の名前、残りは `<元の slug>-remaining-日付.md` を `open/` に)。
- 新しい形式の拡張子を足すたびに、`ROM_SYSTEMS` と拡張子の表 (`fileExtensions.ts`) と `FORMATS` を grep し、重なりを `registry.test.ts` の重複スナップショットで固定する (`.gb` の先例。記憶 `preview-extension-conflicts`)。
- 依存を増やさない: Worker と Worklet は TS/JS の自前、ビルドの道具は `scripts/fm-audio/` と `apps/fm-audio/` に閉じる。npm の依存は足さない。

## 8. 未確認のことと、方針で実測する点

調査 §9 の未確認と、この方針が前提にしている【推】。**判断が変わりうる**ものを先に並べる。

| 点 | 確かめる段 | 結果が変えるもの |
| --- | --- | --- |
| **本番の CSP の下で AudioWorklet のモジュールと、WASM を持つ Worker が動くか**。`/libs/` の応答に Caddy がどの CSP を付けるか (worker にはそのスクリプトの応答の CSP が効く) | F0 | 動かなければ `/libs/fm-audio/` の応答の CSP を Caddy の規則に足す (STEP の先例)。`-sDYNAMIC_EXECUTION=0` で足りるはず |
| `relative` API が**大文字小文字を区別するか** | F2d | 区別するなら §3.6 の試す順を使う。区別しないなら 1 回で足りる |
| `.m` の `sniff` の**誤判定と取りこぼし** (実ファイルの束と、MATLAB/Objective-C のテキスト) | F2d | 誤判定が出れば構造の検査を厳しくする。取りこぼしが多ければ「`.m` は claim しない」に戻す |
| 98fmplayer の**ドライバとチップの結び目** (レジスタ書き込みの口が libopna 固定か、ymfm に差し替えられるか) | F2a・F2e | 固定なら F2e の比較は、ドライバの出す S98 を別のコアに流す形でしか行えず、ドライバの内側のチップの置き換えは**パッチ**の仕事になる。**F2e-1 で確かめた: 固定ではない** (関数ポインタ 4 つ。差し替えはグルーの書き直し。下の「F2e-1 の結果」) |
| libopna が **ハードウェア LFO・SSG-EG に未対応** (調査 §3)。ymfm は持つ。聞こえる差がどれだけか | F2e | ymfm に替えるか、libopna に LFO を足すか、そのままか。**F2e-1 で確かめた: 未対応は事実で、差は大きい (AMS 3 で平均 −4.5 dB・SSG-EG で ±9 dB と包絡の形)。基準の Nuked-OPN2 に近いのは ymfm** (`fm-chip-cores-2026-11-15.md`)。ただし 98fmplayer のドライバは SSG-EG の処理を持たず、LFO を使う曲の頻度は測れていない |
| `renderTo` の**高速に進める速さ** (シークの待ち時間) | F2a | 遅ければ途中の状態を節目ごとに保存する (チェックポイント) 作りにする |
| COOP/COEP を RAG-System の Caddy が出しているか | F0 | この設計は SharedArrayBuffer を使わないので結果は設計を変えない (記録のため) |
| `98fmplayer` の**各サブディレクトリのライセンス** (フォント・`tonedata`・`libopna`・`fmdriver`) と、再サンプルのライブラリの原文 | F0・F2a | 異なる条件があれば `engines.json` に別の行を作り、画面にも出す |
| PMD の PCM 名 (`.ppc` など) と曲名・コメントの**ヘッダの位置** (98fmplayer の `get_comment` までしか読んでいない) | F2a・F12 | `companions(head)` と F12 のパーサの前提 |
| libvgm の**コアごとのライセンス**と YM2608 を ROM 抜きで鳴らす道 | F5 | 表の埋め込みの差し替えの形 (パッチの範囲) |
| mdxmini の元の **mdxplay の原ライセンス**・libkss の `kss-drivers` の条件・GME の MAME の YM2612 を選ぶと GPL になる点 | F6・F7・F8 | `engines.json` の行と、画面の表示 |
| Furnace のエンジンの Emscripten ビルドの可否 | F10 | 行うか行わないか |
| MUCOM88 の取れるドライバとライセンス | F9 | 行うか行わないか |
| FMDSP の配布物の中の文書・Windows 版の有無・画面の細部 | F2c | 画面の配置の細部。無くても §3.7 で決められる |
| 98fmplayer・pmdmini-rs などの**実機との差の客観的な比較**は見つからず | F2e | 比較は同じレジスタ列を別のコアに流して行い、実機との差は主張しない |

**F2e-1 の結果 (2026-11-15。事実は [fm-chip-cores-2026-11-15.md](../../research/done/fm-chip-cores-2026-11-15.md)・選択肢は [fm-chip-core-choice-2026-11-15.md](fm-chip-core-choice-2026-11-15.md)・記録は [fm-music-viewer-f2e1-2026-11-14.md](../../prs/fm-music-viewer-f2e1-2026-11-14.md))** と、**設計との食い違い 4 点**:

1. **結び目は固定でない** (上の §8 の行を直した): ドライバが libopna に結ぶのは `fmdriver_work` の関数ポインタ 4 つ (`opna_writereg`・`opna_readreg`・`opna_status`・`driver_opna_interrupt`) だけで、libopna に結ぶのは `common/fmplayer_work_opna.c` の 64 行。差し替えは「パッチ」ではなくグルーの書き直し。
2. **§6 の F2e の指示「98fmplayer が書き出す S98」**: 98fmplayer に S98 を書き出す口は無い (`libopna/s98gen.c` は S98 を読んで鳴らす側)。道具は自分のトレース形式 (フレーム・レジスタ・値) を `libopna-tool.c` の `dump` で作る。
3. **ymfm の README の主張**: 「YM2608 を実機のダイ写真から解析した正確なエミュレーション」という文は README に無い。README は「100% のデジタル精度は目標でない・精度が要れば Nuked などの decap ベースを使え」と書き、`GeneralInfo.md` は Nuked と Exodus との照合 (OPN2 が主) を挙げる。ymfm の精度は OPNA の実機の基準にならない。
4. **記録の置き場**: 事実は research・判断は plan・変更は prs に分けた (§7 の規約どおり。F2e-1 の最初の記録は 1 つにまとめていた)。

**F0 の実測 (2026-11-14。記録は [fm-music-viewer-f0-2026-11-14.md](../../prs/fm-music-viewer-f0-2026-11-14.md)、手順は docs/fm-audio.md)**:
本番の CSP (`script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:`) の下で、同じオリジンの module Worker (Emscripten の ES モジュール `-sDYNAMIC_EXECUTION=0`) の WASM と、AudioWorklet のモジュールが**動く**。
`/libs/fm-audio/` の応答にも Caddy の「アプリの handle」の CSP が付き、Worker にはその応答の CSP が効く。**`'wasm-unsafe-eval'` だけで足り、Caddy の規則は足さなくてよい**。COOP/COEP は Caddy が出さず、この設計は要らない。
**§3.3 の dev の判定は直す**: 平文 HTTP (非 secure context) でも `AudioWorkletNode` というグローバルは**定義されている** (`AudioContext.prototype.audioWorklet` が無い)。再生の可否は `window.isSecureContext` で決める (TrackerPlayer と同じ。「`AudioWorkletNode` が無ければ」だけでは足りない)。

**音の確認の方法** (原音に近いかは基準の録音が無いので、次の 3 つで固める):
(1) **再現性**: CC0 の曲 (PMD・FMP は 98fmplayer-webasm の試験にあるもの。CC0 なので写してよい)・自作の小さな曲で、WASM の出力の PCM をハッシュで固定する (ゴールデン)。コアの更新で音が変わったことに気づける。
(2) **相互比較**: 同じ曲を別の実装 (PMDWin 系・libvgm・ymfm・QuuBee) で鳴らしたものとスペクトル・包絡で比べる (F2e・F5・F6)。差を数値で記録し、実機との差は主張しない。
(3) **耳**: HTTPS (使い捨ての局所のサーバー) で鳴らし、利用者が聴く。リズム・ADPCM・SSG と FM のバランスは耳で見る項目として、F13 の手順に入れる。

## 9. 利用者に確認が要ること (段の前に止まる所)

1. ~~**ui-kit の Release (F1)**~~ **不要になった** (2026-11-14。ui-kit の解体で、拡張子の表は RAG-System の持ち物になった。F1 は RAG-System の中の変更で、Release も許可も要らない。実装予定の全部の拡張子を 1 回で表に入れる点は §10.1 の 1 のまま)。
2. **`fm-audio` の束とソースの Release (F0)** を RAG-System のリポジトリに上げること (`scripts/assets-dist.py upload`)。
3. **リズムの扱い (F4)**: 合成で作る・ROM 互換のイメージにする・曲と同じフォルダの `ym2608_adpcm_rom.bin` を**任意**で読む、の 3 点。
4. **外のコードへの依存のしかた**: `98fmplayer-webasm` に依存せず、98fmplayer (BSD-2) を自前のラッパーでビルドする。移植側のコードを写す場合は、先に作者に LICENSE を確かめる。
5. **98fmplayer へのパッチ** (PPS・P86・PPZ8・外部音色)。BSD-2 なので変更してよい。上流に返すかは利用者の判断。
6. **libvgm の YM2608 の ROM の表を、ビルドのパッチで自作のイメージに差し替える** (F5)。
7. **MUCOM88 (F9)** のライセンス (Open MUCOM88 は CC BY-NC-SA 4.0)。許す範囲を決めてもらう。
8. **claim しない拡張子**: `.pmd` (MMD のモデル)・`.pps` (Office)・`.imf`・付属のバンク。これでよいか。
9. **ライセンスの原文を確かめられない所**: PMDWin 系 (使わない方針だが記録のため)・98fmplayer-webasm の移植側 (LICENSE が無い。写さない前提)・libvgm のコアごと・mdxmini の原ライセンス。確かめられない所は `engines.json` の行を作らず、その形式を足さない。
10. **ドット字形のフォント**を使うか (Shinonome は Public Domain と調査にあるが、原文は未確認)。

## 10. 利用者の決め (2026-11-14。§9 への回答)

利用者が §9 に答えた。**確定**したことと、**まだ確認が要る**ことを分ける。確定した分は、この節が §3〜§6 の該当の文より優先する。

### 10.1 確定したこと

| §9 | 決め | 方針への効き |
| --- | --- | --- |
| 1 | **拡張子の表に、実装予定の全部の FM 音源の拡張子を、1 回で足してよい** (決めたときは「ui-kit の表に、1 回の Release (ui-kit v0.3.0) で」。ui-kit の解体 (2026-11-14) で、表は RAG-System の `utils/fileExtensions.ts` になり、Release は無くなった)。段ごとに表を直さない | F1 は 1 回の変更に全部入れる。Release・ui-kit のリポジトリへの変更・許可の操作は無い |
| 2 | **`fm-audio` の束 (WASM をビルドした成果物) と、使った上流のソースを、RAG-System の GitHub Release に上げてよい**。GPL 系を含むので、ソースを同じ Release に置く。**ただし F0 では Release を切らない** | F0 は束の作り方と、束を `web-assets` と同じ形で配る設計・検査までを作る。Release の作成 (`scripts/assets-dist.py pack`・`upload`) は F0 の完了後に親が指示する |
| 3 (後半) | 優先は **PMD/FMP**。**dev (平文 HTTP) では再生しない**。リズム ROM は**代替サンプルを自作する** (実機の ROM を同梱しない) | §1 と §3.5 のとおり。F4 で自作 |
| 7 | **MUCOM88 は対象にしない** (Open MUCOM88 は CC BY-NC-SA 4.0 で、GPL 系の許しの外) | **F9 の MUCOM88 は外す**。F9 に残るのは FMP7・MNDRV/NRD の判断 (取れるドライバとライセンスの確認が先) だけ。`.mub` `.muc` は claim しない。§4 の表の `.mub` の行も「専有 (F9 で実装するときだけ)」から外れ、`.mnd` `.nrd` だけが残る |
| 10 | **ドット字形のフォントは、Shinonome の原文のライセンスを確かめてから使う**。確かめられなければ自前のドット字形にする | F2c の最初に原文を取って確かめる。確かめた結果と取った版を `prs/` に書く |
| (全体) | **ライセンスは GPL 系も許す** (§1 の 2 のとおり) | §3.4 の混ざりの表示の仕組みはそのまま作る |

### 10.2 まだ確認が要ること

利用者の回答は上の範囲までで、次は**答えが無い**。該当の段の直前に、親が利用者に確認する (確認が取れるまで、既定の案のまま進めない段もある)。

| §9 | 内容 | 止まる所 |
| --- | --- | --- |
| 3 (前半) | **リズム ROM の 3 つの案** (§3.5): 合成で作る・ROM 互換のイメージにする・曲と同じフォルダの `ym2608_adpcm_rom.bin` を**任意**で読む | F4 の前。利用者の決めは「代替サンプルを自作する」まで。合成/ROM 互換/任意の持ち込みの 3 点は、方針の既定の案のまま進めてよいかを確かめる |
| 4 | **98fmplayer-webasm に依存せず、98fmplayer (BSD-2) を自前のラッパーでビルドする**。移植側のコードを写す場合の作者への LICENSE の確認 | F2a の前。写さない前提なので、写したくなったときだけ止まる |
| 5 | **98fmplayer へのパッチ** (PPS・P86・PPZ8・外部音色)。上流に返すかは利用者の判断 | F2e の前 |
| 6 | **libvgm の YM2608 の ROM の表を、ビルドのパッチで自作のイメージに差し替える** | F5 の前 |
| 8 | **claim しない拡張子**: `.pmd` (MMD のモデル)・`.pps` (Office)・`.imf`・付属のバンク | F1 の前 (拡張子の表に入れる拡張子の一覧を確定するため) |
| 9 | **ライセンスの原文を確かめられない所**: PMDWin 系・98fmplayer-webasm の移植側・libvgm のコアごと・mdxmini の原ライセンス。確かめられなければ `engines.json` の行を作らず、その形式を足さない | 各段 (F5・F6) の最初に、原文を取って確かめる。確かめられなかったものは、その段の `prs/` に書いて親に返す |
| 10 (後半) | 自前のドット字形にするときの作り方 (Shinonome の原文が確かめられなかった場合だけ) | F2c |

F0 (ビルドの足場) は、上の確認が要ることのどれにも依存しない。
