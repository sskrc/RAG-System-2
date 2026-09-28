# MIDI プレイヤーのタイミング — 残り (2026-09-29)

調査: [research/done/midi-player-timing-2026-09-20.md](../../research/done/midi-player-timing-2026-09-20.md) の「残っている事実」7 件。
前回の方針: [plan/done/midi-player-timing-2026-09-20.md](midi-player-timing-2026-09-20.md)、実装記録: [prs/midi-player-timing-2026-09-20.md](../../prs/midi-player-timing-2026-09-20.md)。
前回決めた設計はそのまま守る。時計は `PlaybackAnchor` 1 本 (`Tone.now()` は使わない)。ドラムは 1 音 1 ファイル。
ズームは `applyView` 1 か所。canvas の箱は clientWidth/Height。

## 事実ごとの判断

| # | 事実 | 判断 | 方法 / 理由 |
| --- | --- | --- | --- |
| 1 | Set Tempo (BPM 入力) が効かない | 直す | アンカーに再生速度倍率 `rate` を足す。`songSecondsAt` と `noteScheduleTime` の 2 か所に掛ける。`Tone.Transport` の残骸は消す |
| 2 | Lite の一時停止で鳴り残る | 直す | 取り消しのたびに Lite の声 (PolySynth / NoiseSynth) を作り直す |
| 3 | 裏タブで無音のまま進む | 直す | スケジューラを Tone の Worker の tick でも回す。遅れたときはアンカーを「最後に渡した音」へ付け直す |
| 4 | Lite は 64 声を超えると落とす | 行わない | 下の「入れないもの」 |
| 5 | 出力レイテンシを補正していない | 行わない | 下の「入れないもの」 |
| 6 | SMPTE 分割の MIDI が NaN | 直す | ヘッダの分割を自分で読み、SMPTE は「実時間の tick」として ppq を作る |
| 7 | Lite の打楽器がホワイトノイズ 1 種 | 行わない | 下の「入れないもの」 |

## 方針

- **1. rate はアンカーの一部。** `PlaybackAnchor { positionSec, startedAtCtx, rate }`。
  曲の位置は `positionSec + (ctx − startedAtCtx) × rate`、ノートの予約は `startedAtCtx + (曲秒 − positionSec) / rate`。
  音も再生ヘッドも同じアンカーから引くので、経路の間はずれない。
  BPM 入力は「今の位置のファイルのテンポ」に対する比として `rate` にする。テンポマップ全体を同じ比で伸縮する。
  表示の BPM は `ファイルの BPM × rate`。`rate` は 0.25〜4 に丸める。
  再生中に変えたら、今の位置でアンカーを切り直し (`retimeAnchor`)、予約済みを取り消して詰め直す (シークと同じ)。
  曲の位置は連続する。変えた瞬間に鳴っている音は切れる。
  `Tone.Transport` の読み手は BPM 入力だけだったので、start/pause/seconds/PPQ/schedule の同期を全部消す。
  タイマーと進捗バーはファイルの時間のまま (総時間は rate で縮めない)。
  コンパクト表示と全画面の受け渡し (`onStateChange`) は tick と再生状態だけなので、rate は渡らない。
- **2. Lite の声は作り直す。** Tone の PolySynth は lookAhead (0.1 s) より先の attack を `context.setTimeout` に置き、取り消す手段が無い。
  `releaseAll()` は鳴っている声にしか届かず、しかも lookAhead 分遅れて効く。
  `dispose()` すれば、待っている attack は `disposed` を見て捨てられ、鳴っている声も止まる。
  そこで一時停止・シーク・停止・テンポ変更のたびに Lite の声を作り直す。音色の設定は ref に持ち、作り直しでも失わない。
- **3. 裏タブ: 予約を止めない + 遅れたら付け直す。** 実測では、Chrome は非表示タブの `setInterval` を 1 Hz に絞る。
  ただし一度でも音が出たページは絞らない。絞られるのは、音が出る前に裏へ回ったとき (前奏の休符など) と、Chrome 以外。
  1 Hz のポンプは 200 ms の先読みに届かず、音が出ないので絞りも解けない (無音のまま進む)。
  - Tone の Context は Worker 由来の `tick` を 50 ms ごとに出す (clockSource `worker`)。Worker のタイマーは絞られない (実測)。
    スケジューラを page の interval と `tick` の両方で回す。どちらから呼ばれても、渡した音から先しか積まないので二重にはならない。
  - それでも遅れたとき (Worker が使えず Tone が timeout 時計に落ちた、メインスレッドが長く止まった) は、
    曲の位置が「最後に積んだ位置 + 許容」を超えた時点で、アンカーを最後に積んだ位置に付け直す (`catchUpAnchor`)。
    曲は止まっていた分だけ後ろへずれるが、音を飛ばさない。再生ヘッドは常に鳴った音と同じ位置にいる。
  - タブが表に戻った瞬間にも 1 回回す。最初の描画の前に付け直しが済む。
  - 裏に回ったら止める案は採らない。裏で聴き続けたい人がいる。先読みを延ばす案も採らない。1 Hz を超える絞り (Safari、Chrome の強い絞り) に届かない。
- **6. SMPTE は実時間。** 分割の最上位ビットが立つと、tick は `fps × ticksPerFrame` で 1 秒になり、Set Tempo は時間に効かない。
  `@tonejs/midi` はこのとき `ppq` を undefined のままにし、`duration` も NaN になる。
  ヘッダの 12〜13 バイト目を自分で読み (`readTimeDivision`)、SMPTE なら「120 bpm 固定のテンポマップ + ppq = tick/秒 × 60 / 120」にする (`timingBasis`)。
  fps の 29 は 29.97 (30 drop frame)。BPM 表示は 120 の仮値で、Set Tempo の比の基準になる。
  曲の長さは `midi.duration` ではなく自前のテンポマップから出す (ppq の曲でも同じ値になる)。

## 入れないもの

| 項目 | 理由 |
| --- | --- |
| 4. Lite の 64 声上限 | 実測で、dev の曲の同時発音 (release 0.3 s の尾込み) は `setono_hanayome.mid` 22 声、`yumeno_tocyuu.mid` 43 声で、上限に届かない。届くのは `rush_e_real.mid` だけで、最大 1,445 声、134 秒中 55 秒が 64 声超え。Lite で密な区間 (78 s から 7.6 s) を鳴らすと 249 音を落とした。どの固定上限でもこの曲は覆えない。上げると、弱い端末ではオーディオスレッドが詰まり、全部の声が割れる (声 1 つが oscillator + envelope、fat 系は 3 本)。音を落とす方が壊れ方として軽い。Lite は音源ホストが無いときの代わりで、通常の WAF 経路には上限が無い |
| 5. 出力レイテンシの補正 | Tone の `rawContext` は standardized-audio-context の包みで、`outputLatency` も `getOutputTimestamp` も持たない (実機で undefined)。値は包みの private な `_nativeAudioContext` にしか無い。しかも実測では `outputLatency` が 1 秒ほどで 8 → 32 → 48 → 8 → 40 ms と跳ぶ (`getOutputTimestamp` の遅れも同じく動く)。そのまま引くと再生ヘッドが最大 40 ms (既定の拡大で約 6 px) 前後に揺れ、戻ることもある。直すには Tone の Context をネイティブの AudioContext で作り直し、平滑化を入れる必要がある。アンカーへの 1 行では済まない。ずれは WAF と Lite で同じ量なので、経路の間の差にはならない |
| 7. Lite の打楽器の音色 | タイミングではなく音色の話。音源ホストがあればドラムは 1 音 1 ファイルの WAF で鳴る。キット (MembraneSynth / MetalSynth) を足すと、それぞれに 2. の作り直しと同時発音の扱いが要る。MembraneSynth は単音なので、重なったキックが互いに切れる |

---

## 段 0. 修正前の実測 ✅

dev 実機 (`http://100.89.33.65:28080`、無認証、Vite dev) をヘッドレス Chrome + CDP で開いて測った。
ハーネスは前回と同じ考え方 (`AudioBufferSourceNode.start` / `OscillatorNode.start` / `queueWaveTable` を包む、再生ヘッドは `clearRect` の中で読む)。
出力は、destination へつながる全ノードを ScriptProcessor にも流して RMS を取った (dev は平文 HTTP で AudioWorklet が使えない)。

- [x] **1.** `setono_hanayome.mid` を 3 s 再生して BPM 欄に 240 を入れた。前後とも、ノートの傾き 1.0000・再生ヘッドの傾き 1.0000 (曲秒/ctx 秒)。何も変わらない
- [x] **2.** ソースフォント遮断 (全 Lite) で 3 s 再生して一時停止。一時停止の後も RMS 7e-2 の音が 1.5 s 以上続き、停止中に osc の start が 2 回あった。
      WAF では 1 ブロック (10.7 ms) で無音になる
- [x] **3.** 1 秒おきに音が 1 つ、最初の音が 1.5 s の MIDI を CDP で配り、再生直後にタブを裏へ 14 s 回した。
      2 回中 1 回は、page の interval が 14 s ずっと 1,000 ms 間隔に絞られ、ノートの予約は 0/12、音のある 0.25 s 区間は 0/56。再生ヘッドだけ進んだ。
      もう 1 回は、1 Hz のポンプが 4 音目をたまたま拾い、音が出た時点で絞りが解けた (9/12、最初の 3 音が鳴らなかった)。
      同じ条件で、一度音が出た後に裏へ回すと絞られない (`setono_hanayome.mid` で 88/88)。空の data: ページでは絞られ (2 回/2 s)、1 s 鳴らしたページは絞られない (80 回/2 s)。Worker の interval は裏でも 25 ms のまま
- [x] **3 (関連).** メインスレッドを 700 ms 止めると、止まっていた間の音 (曲 3.18 s と 3.47 s の和音 8 音) を捨て、再生ヘッドはそのまま進んだ (曲 0〜5.41 s で 48/56)
- [x] **5.** 音 (予約時刻 + `outputLatency`) − 絵 = +39 ms (中央値)。`outputLatency` は 8〜48 ms を行き来した。`rawContext.outputLatency` は undefined
- [x] **6.** 25 fps × 40 tick/frame の SMPTE MIDI (0.5 s おきに 16 音、無視されるべき 60 bpm の Set Tempo 付き) を CDP で配った。
      タイマーは `NaN:NaN / NaN:NaN`、`WAF error … cancelScheduledValues … non-finite` が 16 回、音は 0
- [x] **4.** `rush_e_real.mid` の 78 s から Lite で 7.6 s 鳴らし、`Max polyphony exceeded. Note dropped.` が 249 回

## 段 1. 純関数とテスト ✅

- [x] `midiTiming.ts`: `PlaybackAnchor.rate`、`songSecondsAt` / `noteScheduleTime` に rate を掛ける、`contextSeconds` (ノートの長さ)
- [x] 同: `clampPlaybackRate`、`rateForBpm`、`retimeAnchor` (曲の位置を連続に保つ)、`catchUpAnchor`
- [x] 同: `readTimeDivision`、`timingBasis` (SMPTE と壊れたヘッダの ppq)
- [x] `__tests__/midiTiming.test.ts` に 15 件足した (計 32 件)。rate を変えても曲の位置が連続 (4 回続けて変えてもずれない)・予約と再生ヘッドが同じ rate で動く・
      開始待ちの間は rate だけ替わる・付け直し・SMPTE の ppq (25 fps と 29.97 fps)・壊れたヘッダでも NaN が出ない。
      **結果**: コンテナの vitest で 32/32

## 段 2. Set Tempo (1) ✅

- [x] アンカーの ref を 1 つにまとめ (`anchorRef`)、`rate` をそこに持つ。ファイルを読み直したら 1 に戻す
- [x] `applyBpm` → `changePlaybackRate`。BPM 表示と入力欄の初期値は `ファイルの BPM × rate`
- [x] スケジューラの先読みを `SCHEDULE_AHEAD_SEC × rate` 曲秒に、ノートの長さを `/ rate` に
- [x] `Tone.Transport` の呼び出しを全部消す
- [x] スケジューラの位置を tick ではなく曲秒で戻す (`findStartIndexAtSec`)。開始待ちの間にテンポを変えたとき、秒から戻した tick が
      ノートの tick をわずかに越えて先頭の音を飛ばすのを避ける
- [x] 実機: `setono_hanayome.mid` を 3 s 再生 (その位置は 102 bpm) → 204 を入れる → 4 s → 51 を入れる → 3 s。
      **結果**: 再生ヘッドの傾き 0.9996 → 2.0001 → 0.5001、ノートの傾き 1.0000 → 2.0002 → 0.5000。
      予約 − 絵は −0.7 / −0.3 / −0.2 ms、期待オンセットは 15/15・136/136・26/26 鳴った。
      変えた瞬間の曲の位置は、前後の直線で 3.1597 s と 3.1598 s、11.5443 s と 11.5445 s (0.2 ms 以内)。
      BPM 欄は 102 → 204 → 51 と出た。Lite (ソースフォント遮断) でも 204 の後の傾き 1.9997、100/100 が 20 ms 以内

## 段 3. Lite の一時停止 (2) ✅

- [x] `createLiteVoices` / `liteVoiceOptions` をモジュール関数にし、`cancelQueuedSounds` で Lite の声を作り直す。音色の設定は `liteOptionsRef` に持つ
- [x] 実機 (ソースフォント遮断): 3 s 再生して一時停止。
      **結果**: 音は一時停止から 1 ブロック (+10.7 ms、WAF と同じ) で消え、停止中の start は 0 (修正前は 1.5 s 以上鳴り続け、start 2)。
      波形を SINE に替えてからシークしても、作り直した声は sine (osc の start 17 件すべて)。既定のままなら square (19 件)

## 段 4. 裏タブ (3) ✅

- [x] スケジューラの effect で `Tone.context.on('tick')` と `visibilitychange` からも回す
- [x] `pumpScheduler` の頭で `catchUpAnchor`。積んだ位置を `scheduledUntilSecRef` に持つ (再生・シーク・テンポ変更で位置に戻す)
- [x] 実機: 段 0 の 1 秒おきの MIDI で、再生直後に 14 s 裏へ。
      **結果**: 2 回とも最初の音から 12/12 が予約され (修正前 0/12 と 9/12)、先読みは 179〜195 ms (いつもどおり)。音のある 0.25 s 区間は 36/56 (修正前 0/56)。
      page の interval は最初の音が出るまで 1,000 ms 間隔のままで、その間は Tone の tick が回していた
- [x] 実機: `setono_hanayome.mid` を 3 s 再生して 5 s 裏へ。88/88 が鳴り、表に戻った後の予約 − 絵は −0.3 ms、47/47
- [x] 実機: メインスレッドを 700 ms 止める。
      **結果**: 曲 0〜4.86 s の 42/42 が鳴った (修正前は 48/56、曲 3.18 s と 3.47 s の和音 8 音を捨てた)。
      止まった後の曲の位置は 554 ms 後ろへずれた (止まっていた 704 ms − 先読み 200 ms + 開始の 50 ms)。再生ヘッドはそのずれた位置から進む

## 段 5. SMPTE (6) ✅

- [x] 初期化で `readTimeDivision` + `timingBasis` を使い、曲の長さを自前のテンポマップから出す
- [x] 実機: 段 0 の SMPTE MIDI を 9 s 再生。
      **結果**: タイマーは `0:00 / 0:07` (修正前 `NaN:NaN / NaN:NaN`)。16 音が 0.5000 s おきに予約され、長さは 0.250 s、警告 0 (修正前 16 件)。
      予約 − 絵 −0.4 ms、15/15。BPM 欄は 120 (仮値)。7.75 s で自分で止まった。29.97 fps は単体テストだけ

## 段 6. 検証 ✅

- [x] ホスト: `tsc -p tsconfig.app.json --noEmit` で触った 3 ファイルにエラー 0 (全体の 3 件は別作業中の `FullPreviewOverlay.tsx`)。
      `eslint` は error 0、warning は元からある `no-explicit-any` 10 件 (修正前 11 件)
- [x] コンテナ: vitest の Audio 2 ファイル 42/42。全体は 929/930 で、落ちた 1 件は別作業中の `FullPreviewOverlay.tsx` の翻訳キー (`preview.textTruncated`)
- [x] 実機で前回の回帰: 再生・tick 7200 へシーク・一時停止 1.5 s・再開で、予約 − 絵 −0.0 / −0.4 / −0.6 ms、13/13・51/51・52/52 (シーク直後の先頭を含む)。
      Lite でも 13/13・51/51

## 段 7. 記録 ✅

- [x] `prs/midi-player-timing-remaining-2026-09-29.md`
- [x] 全部済んだので、この plan を `plan/done/` へ、research を `research/done/` へ

## 進捗

| # | 事実 | 状態 |
| --- | --- | --- |
| 1 | Set Tempo が効かない | ✅ 2026-09-29 |
| 2 | Lite の一時停止で鳴り残る | ✅ 2026-09-29 |
| 3 | 裏タブで無音のまま進む | ✅ 2026-09-29 |
| 4 | Lite の 64 声上限 | ✅ 行わない (理由は「入れないもの」、実測は段 0) |
| 5 | 出力レイテンシ未補正 | ✅ 行わない (理由は「入れないもの」、実測は段 0) |
| 6 | SMPTE 分割で NaN | ✅ 2026-09-29 |
| 7 | Lite の打楽器の音色 | ✅ 行わない (理由は「入れないもの」) |
