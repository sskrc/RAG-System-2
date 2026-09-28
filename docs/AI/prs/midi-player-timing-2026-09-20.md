# MIDI プレイヤーのタイミングずれを直す — 実装記録 (2026-09-20)

調査: `docs/AI/research/done/midi-player-timing-2026-09-20.md` (残作業だけに縮めてあった。残りは 2026-09-29 に処理)。
方針: `docs/AI/plan/done/midi-player-timing-2026-09-20.md`。

## 何が起きていたか

1. ドラムのプリセット名 `12835_0_GeneralUserGS_sf2_file` が既定ホストに無い (404)。WebAudioFont のドラムは
   1 打楽器 1 ファイルで、GeneralUserGS 系のドラムはカタログに 0 件。
2. WAF ローダの `waitLoad` は**全体**の進捗が 1 になるまで待つので、404 が 1 つあると正常にロードできた旋律楽器の
   コールバックも来ない。コンポーネント側の 10 s タイムアウトが全プリセットを null にし、**ドラム入り MIDI は全トラック Lite**・ロード 12 s。
3. Lite 経路は `Tone.now()` (= `currentTime + lookAhead 0.1`) で鳴らし、WAF 経路と再生ヘッドは生の `currentTime` を使っていたので、
   Lite の音は**絵より一律 100 ms 遅い**。
4. 開始・シーク直後の最初の音は、`setInterval(25 ms)` の初回発火を待つ分 25〜50 ms 遅れ、50 ms 超は捨てられていた。
5. (実測で見つかった副産物) ロード中も再生ボタンが押せ、押すと Lite で鳴り、ロード完了時の `syncPlaybackPosition(0)` で曲頭へ戻っていた。

## 何を変えたか

### 新規 `Viewers/Audio/midiTiming.ts` (+ `__tests__/midiTiming.test.ts`、17 件)

- テンポマップ 4 関数を MidiDAWPlayer.tsx から移動 (中身は同じ)。
- `melodicPresetName(program)` / `drumPresetName(pitch, catalogKeys)` / `presetVariableName(name)`:
  旋律は `XXX0_GeneralUserGS_sf2_file`、打楽器は `128<note>_0_SBLive_sf2` を優先し無ければそのノートの先頭候補、
  カタログ外は null (その音だけ Lite)。変数名は `_tone_…` / `_drum_…`。
- `wafNoteDuration(dur, isPercussion)`: 打楽器は `max(2, dur)` (ワンショットはサンプル長で止まる)、旋律は従来の `max(0.1, dur)`。
- `PlaybackAnchor { positionSec, startedAtCtx }`、`songSecondsAt(anchor, ctxNow)`、
  `noteScheduleTime(anchor, startTimeSec, ctxNow, lateTolerance = 0.05)`、`START_LATENCY_SEC = 0.05`。

### `MidiDAWPlayer.tsx`

- **ローダ**: `loadWafPreset(player, ctx, url, varName)` をモジュール関数として追加。`<script>` を自分で挿して onload/onerror を見る、
  既に `window[varName]` があれば挿さない、`player.adjustPreset` でデコードして `loader.loaded(varName)` をそのプリセットだけポーリング、
  15 s で null。`startLoad` / `waitLoad` は使わない。結果は `Promise.all` 後に一度だけ `instrumentsRef` に入れ、後から書き換えない。
- **ドラム**: `MidiNote.presetName` を追加し、ノート抽出時に決める。`requiredPresets` / `liteSet` / スケジューラは全部これを見る。
  `getWAFInstrumentName` は削除。
- **時計**: `syncPlaybackPosition` が `startedAtCtx = currentTime + 0.05` を置く。`getPlaybackSeconds` は `songSecondsAt`。
  スケジューラ本体を `pumpScheduler` に出し、`noteScheduleTime` の絶対時刻を WAF・PolySynth・NoiseSynth で共通に使う。`Tone.now()` は消えた。
  interval は `useEffectEvent(pumpScheduler)` 経由で、effect 開始時に 1 回即実行。
- **操作の統合**: `startPlayback` / `pausePlayback` / `seekToTick` を作り、再生ボタン・Space・props 同期 (`initialTick` / `initialPlaying`)・
  停止・ピアノロールクリックの 4 か所に重複していた手順を置き換えた。props 同期の effect は `useEffectEvent` で包んで `exhaustive-deps` を満たす。
- **ロード完了時**: 既に再生中なら位置を 0 に戻さない。
- 副次: 旧コードは WAF プレイヤーが無いと Lite すら鳴らなかった (`if (!player …) return`)。今は WAF 無しでも Lite で鳴る。

## 変えなかったもの

- Set Tempo (BPM 入力) が no-op なこと、Lite の一時停止で予約済みが最大 200 ms 鳴り残ること、非表示タブの無音進行、
  `outputLatency` 未補正、SMPTE 分割の NaN、`Tone.Transport` の残骸。理由は plan の「入れないもの」。research に残してある。
- Lite 側の音色 (square + white noise)、`maxPolyphony = 64`。

## 検証

dev 実機 (`rag-system-dev`、無認証、Vite dev) の `setono_hanayome.mid` (ch 10 ドラム 8 音、テンポ変更 44 回) を
ヘッドレス Chrome + CDP で開き、`AudioBufferSourceNode.start` / `OscillatorNode.start` / `queueWaveTable` を包んで予約時刻を、
draw() が進捗バー幅を書いた直後の `clearRect` の中で再生ヘッド位置を、同じ AudioContext 時計で取った。
期待オンセットは `@tonejs/midi` でホスト側に計算。

| | 修正前 | 修正後 (ソースフォント有) | 修正後 (ソースフォント遮断 = 全 Lite) |
| --- | --- | --- | --- |
| ロード完了まで | 11,759〜12,007 ms | 2,511〜3,579 ms | 2,380 ms |
| Lite トラック | 11/11 | **0/11** (17 プリセット) | 11/11 (警告 15 件、即時) |
| 音 − 絵 (旋律) | **+100 ms** (93/93) | **0 ms** (中央値、p5/p95 とも) | **0 ms** (36/36) |
| 音 − 絵 (打楽器) | +100 ms (45/50) | 0 ms | 0 ms |
| 再生開始 / シーク / 再開の区間で発音があった期待オンセット | (未計測) | 42/42、74/74、71/71 | 61/61、74/74 |
| シーク直後の先頭 7 音 | (未計測) | 期待 8.471 s に対して 0 ms、7/7 | 0 ms、7/7 |

- Tone 15.1.22 の実機値: `lookAhead 0.1`、`now() − currentTime = 0.100`、`latencyHint interactive`。
- ホスト: `tsc -p tsconfig.app.json --noEmit` 通過、`eslint` error 0 (warning は元からの `no-explicit-any` 11 件、修正前 13 件)。
- コンテナ: `corepack pnpm test` 38 ファイル 482 件全緑 (新規 17 件を含む)。

## ハーネスで踏んだ罠 (次に同じ測定をする人へ)

- Vite dev は数百モジュールを配るので `performance` の resource timing バッファ (既定 250) が溢れ、ソースフォントの
  リクエストが「0 件」に見える。`performance.setResourceTimingBufferSize(20000)` を最初に呼ぶ。
- フルモードの再生ボタンはロード中も DOM にある。「準備完了」は `.status-pane--overlay` が消えたことで判定する。
- 再生ヘッドを自分の rAF で読むと、コンポーネントの draw() (キャンバス描画 ≈50 ms) の後になり +50 ms のバイアスが乗る。
- Tone の `lookAhead` は ESM の中にあるので外から触れない。Vite の `/node_modules/.vite/deps/tone.js?v=…` を
  ページ内で `import()` すると同じインスタンスが返る (計測が終わってから呼ぶ。dep 再最適化で reload されることがある)。
- 注入スクリプトはテンプレートリテラルの中なので `\(` のようなエスケープが消える。正規表現を避けて文字列操作で書く。
