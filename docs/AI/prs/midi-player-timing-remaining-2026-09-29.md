# MIDI プレイヤーのタイミング — 残りを直す (2026-09-29)

調査: [research/done/midi-player-timing-2026-09-20.md](../research/done/midi-player-timing-2026-09-20.md) の「残っている事実」7 件。
方針: [plan/done/midi-player-timing-remaining-2026-09-29.md](../plan/done/midi-player-timing-remaining-2026-09-29.md)。
前回の記録: [prs/midi-player-timing-2026-09-20.md](midi-player-timing-2026-09-20.md)。

直したのは 4 件 (Set Tempo・Lite の一時停止・裏タブ・SMPTE)。行わないのは 3 件 (Lite の 64 声上限・出力レイテンシ・Lite の打楽器の音色)。理由は plan の「入れないもの」。

## 何が起きていたか

1. BPM 欄は `Tone.Transport.bpm` を変えるだけだった。音も再生ヘッドも `PlaybackAnchor` と事前計算のテンポマップで動くので、何も変わらなかった。
2. Lite の一時停止は `releaseAll()` だけだった。Tone の PolySynth は lookAhead (0.1 s) より先の attack を `context.setTimeout` に置くので、
   それが一時停止の後に鳴り、長い音はその長さだけ続いた (実測 1.5 s 以上)。
3. Chrome は非表示タブの `setInterval` を 1 Hz に絞る。一度でも音が出たページは絞らないので、絞られるのは音が出る前に裏へ回ったときだけ。
   1 Hz のポンプは 200 ms の先読みに届かず、音が出ないので絞りも解けない。曲は無音のまま進んだ。
   メインスレッドが長く止まったときも、止まっていた間の音を捨てて再生ヘッドだけ進んだ。
4. SMPTE 分割の MIDI は `@tonejs/midi` の `ppq` が undefined になり、全部の時刻と `midi.duration` が NaN だった。
   タイマーは `NaN:NaN / NaN:NaN`、WAF は NaN の時刻で例外を 16 回出し、音は出なかった。

## 何を変えたか

### `Viewers/Audio/midiTiming.ts` (+ `__tests__/midiTiming.test.ts`、15 件追加で 32 件)

- `PlaybackAnchor` に `rate` (曲秒 / context 秒) を足した。`songSecondsAt` は `× rate`、`noteScheduleTime` は `/ rate`。
- `contextSeconds(anchor, 曲秒)`: ノートの長さを context 秒にする。
- `clampPlaybackRate` (0.25〜4)、`rateForBpm(入力, ファイルの BPM)`、`retimeAnchor(anchor, rate, ctxNow)` (曲の位置を連続に保って切り直す。開始待ちの間は rate だけ替える)。
- `catchUpAnchor(anchor, 積んだ位置, ctxNow)`: 曲の位置が「積んだ位置 + 許容 × rate」を超えたら、積んだ位置を `ctxNow + 0.05` に置いたアンカーを返す。
- `readTimeDivision(bytes)` (MThd の 12〜13 バイト目)、`timingBasis(分割, パーサの ppq, テンポ)`:
  SMPTE は 120 bpm 固定 + `ppq = fps × ticksPerFrame × 60 / 120`、29 は 29.97。ppq が使えなければヘッダの値、それも無ければ 480。

### `MidiDAWPlayer.tsx`

- **アンカー**: `playbackPositionSecRef` / `playbackStartedAtSecRef` を `anchorRef` 1 つにまとめた。ファイルを読むと `rate` は 1 に戻る。
- **Set Tempo**: `applyBpm` → `changePlaybackRate`。再生中は `retimeAnchor` → 予約済みを取り消し → 詰め直し (シークと同じ)。
  BPM 表示と入力欄の初期値は `ファイルの BPM × rate` (`shownBpm`)。先読みは `SCHEDULE_AHEAD_SEC × rate` 曲秒、ノートの長さは `contextSeconds`。
- **`Tone.Transport` を撤去**: start/pause/stop/seconds/ticks/PPQ/bpm/schedule/cancel の呼び出しを全部消した。読み手は BPM 欄だけだった。
- **Lite の声**: `liteVoiceOptions` / `createLiteVoices` をモジュール関数にした。`cancelQueuedSounds` (一時停止・シーク・停止・テンポ変更・曲の終わり) は
  WAF の `cancelQueue` に加えて `resetLiteVoices` で声を dispose して作り直す。音色の設定は `liteOptionsRef` に持つ。
  アンマウントは `cancelWafQueue` + `disposeLiteVoices` (作り直さない)。
- **裏タブ**: スケジューラの effect は page の interval に加えて `Tone.context.on('tick')` (Worker 由来、50 ms) と `visibilitychange` (表に戻ったとき) からも回す。
  `pumpScheduler` は頭で `catchUpAnchor` を見て、積んだ位置を `scheduledUntilSecRef` に残す。再生・シーク・テンポ変更で位置に戻す。
- **スケジューラの位置は曲秒で戻す** (`findStartIndexAtSec`)。秒から戻した tick はノートの tick をわずかに越えることがあり、開始待ちの間にテンポを変えると先頭の音を飛ばす。
- **SMPTE**: 初期化で `timingBasis(readTimeDivision(…), midi.header.ppq, tempos)` を使う。曲の長さは `midi.duration` ではなく自前のテンポマップから出す。

## 変えなかったもの

- Lite の `maxPolyphony = 64`、`outputLatency` の補正、Lite の打楽器の音色。理由は plan の「入れないもの」(実測の数値付き)。
- タイマーと進捗バーはファイルの時間のまま。総時間は rate で縮めない。
- `onStateChange` の受け渡し (コンパクト ⇄ 全画面) は tick と再生状態だけで、rate は渡らない。
- テンポを変えた瞬間に鳴っている音は切れる (シークと同じ扱い)。

## 検証

dev 実機 (`rag-system-dev`、無認証、Vite dev) をヘッドレス Chrome + CDP で開いた。予約時刻は `AudioBufferSourceNode.start` / `OscillatorNode.start` / `queueWaveTable` を包んで、
再生ヘッドは draw() の `clearRect` の中で進捗バーから、出力は destination へつながる全ノードを ScriptProcessor に流した RMS で取った。
SMPTE と裏タブ用の MIDI はスクラッチで作り、`Fetch.fulfillRequest` で `setono_hanayome.mid` の本文の代わりに配った (dev には何も書いていない)。

| | 修正前 | 修正後 |
| --- | --- | --- |
| BPM 欄に 2 倍 (102 → 204) を入れる | ノート・再生ヘッドの傾き 1.0000 のまま | 2.0002 / 2.0001、次に 51 で 0.5000 / 0.5001 |
| テンポを変えた瞬間の曲の位置 | — | 前後の直線の差 0.1〜0.2 ms |
| テンポ変更後の予約 − 絵、鳴った期待オンセット | — | −0.3 ms・136/136、−0.2 ms・26/26 (Lite でも 100/100) |
| Lite の一時停止の後の音 | 1.5 s 以上 (RMS 7e-2)、停止中の start 2 | 10.7 ms (1 ブロック、WAF と同じ)、start 0 |
| 裏タブ (1 秒おきの音、再生直後に 14 s 裏へ) | 0/12 と 9/12、音のある区間 0/56 | 12/12 (2 回とも)、36/56 |
| 裏タブ (`setono_hanayome.mid`、鳴らしてから 5 s 裏へ) | 88/88 (絞られない) | 88/88、戻った後の予約 − 絵 −0.3 ms |
| メインスレッドを 700 ms 止める | 48/56 (和音 8 音を捨てた) | 42/42、曲の位置は 554 ms 後ろへずれる |
| SMPTE 25 fps × 40 | `NaN:NaN / NaN:NaN`、例外 16、音 0 | `0:00 / 0:07`、16 音が 0.5000 s おき、警告 0 |
| 前回の回帰 (再生・シーク・再開の予約 − 絵) | 0 ms | −0.0 / −0.4 / −0.6 ms、13/13・51/51・52/52 |

- Lite の波形を SINE に替えてからシークしても、作り直した声は sine (17/17)。既定は square (19/19)。
- Tone 15.1.22 の実機値: `clockSource worker`、`updateInterval 0.05`、`lookAhead 0.1`。
- ホスト: `tsc -p tsconfig.app.json --noEmit` で触った 3 ファイルにエラー 0。`eslint` は error 0、warning は元からの `no-explicit-any` 10 件 (修正前 11 件)。
- コンテナ: vitest の Audio 2 ファイル 42/42。全体は 929/930 で、落ちた 1 件は別作業中の `FullPreviewOverlay.tsx` の翻訳キー。

## ハーネスで踏んだ罠 (次に同じ測定をする人へ)

- dev は平文 HTTP なので `AudioWorklet` が無い (`audioWorklet` が undefined)。出力の RMS は ScriptProcessor で取る。
  その `playbackTime` は描画の時計から一定ではないずれがあるので、絶対値ではなく WAF と Lite の比較に使う。
- Tone の `rawContext` は standardized-audio-context の包みで、`instanceof AudioContext` が false。`outputLatency` は包みに無い。
  destination への接続はネイティブの `AudioNode.prototype.connect` で捕まえられる。
- ヘッドレス Chrome でも、`Target.createTarget` の別タブを `Target.activateTarget` すると元のページは `visibilityState = hidden` になり、タイマーも本物どおり絞られる。
- 絞りは「一度音が出たか」で決まる。確かめたいときは、最初の音が遅く、音と音の間が 1 s の MIDI を使う。
  0.25 s おきだと 1 Hz のポンプがどれかを拾い、音が出た時点で絞りが解けてしまう。
- 1 s おきの MIDI では、予約時刻と期待オンセットの差の最頻値で原点を決めると整数秒ずれる。原点は再生を押した時刻から決める。
- 曲が終わった後に再生ボタンを押すと、一時停止ではなく頭からの再生になる。「停止中の start」を数えるときは曲の長さに注意する。
