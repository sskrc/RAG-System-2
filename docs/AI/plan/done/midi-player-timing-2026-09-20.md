# MIDI プレイヤーのタイミングずれを直す (2026-09-20)

調査: [research/open/midi-player-timing-2026-09-20.md](../../research/open/midi-player-timing-2026-09-20.md)。
実装記録: [prs/midi-player-timing-2026-09-20.md](../../prs/midi-player-timing-2026-09-20.md)。
対象は調査の A (ドラム入り MIDI が全 Lite に落ちて 100 ms 遅れる) と B (開始・シーク直後の最初の音が遅れる)。
**全段 ✅ (2026-09-20)。**

## 方針

- **音の時刻は 1 本の時計で決める。** 「曲の位置 ⇄ AudioContext 時刻」のアンカー 1 組 (`PlaybackAnchor`) を唯一の基準にし、
  WAF も Tone.js のフォールバックも `startedAtCtx + (note.startTimeSec − positionSec)` の絶対時刻で予約する。
  `Tone.now()` (lookAhead +0.1 s) は使わない。再生ヘッドも同じアンカーから引く。
- **開始位置は少し先に置く。** 再生・シークのたびに `startedAtCtx = currentTime + 0.05` とし、開始位置ちょうどのノートが
  最初のスケジューラ通過時点でまだ未来にあるようにする。再生ヘッドは `Math.max(0, …)` で 50 ms 静止してから動く
  (音と同じ時計なので絵と音は揃う)。スケジューラは interval を待たず開始直後に 1 回回す。
- **プリセットは 1 つずつ待つ。** WAF ローダの `waitLoad` (全体進捗待ち) は使わず、`<script>` の onload / onerror を
  自分で見て、デコードはそのプリセットの `loader.loaded(varName)` だけをポーリングする。404 は即 null、
  タイムアウトはプリセット単位。タイムアウト後に遅れて完了しても `instrumentsRef` は書き換えない。
- **ドラムは 1 音 1 ファイル。** WebAudioFont のドラムは `128<ノート>_<variant>_<sf2>.js` に 1 打楽器ずつ入っている
  (変数名 `_drum_<key>`)。曲で使う打楽器ノートごとにカタログ (`loader.drumKeys()`) から選んで読む。
  35〜81 を全部持つ `_0_SBLive_sf2` を優先し、無ければそのノートの先頭候補。カタログ外のノートだけ Lite (NoiseSynth)。
  ドラムのサンプルはループ無し (`loopStart: 0`) なので長い duration を渡してもサンプル長で止まる。
  MIDI のドラムノートは 1 tick のことが多く `Math.max(0.1, dur)` では鳴りきらないので、打楽器は `Math.max(dur, 2)` にする。
- **純関数は切り出してテストする。** テンポマップ・プリセット名の決定・スケジューラの時刻計算を `midiTiming.ts` に出し、vitest で固定する。

## 入れないもの (この plan では触らない)

| 項目 | 理由 |
| --- | --- |
| Set Tempo (BPM 入力) が no-op | 直すには再生速度倍率 (`rate`) を時計に足す別の仕事。時計を 1 本にした後なら小さく入るので、次の依頼で |
| Lite の一時停止で最大 200 ms 鳴り残る | Tone.PolySynth は予約済み attack を取り消せない。synth の作り直しが要り、今回のずれとは別枝 |
| 非表示タブで無音のまま進む | `setInterval` の絞り込みは Web の仕様。Worker 時計や先読み延長は別設計 |
| `AudioContext.outputLatency` の補正 | WAF 経路でも同じ量。絵を音に寄せる話で、今回の「経路間の差」とは別 |
| SMPTE 分割 MIDI の NaN | 未検証。該当ファイルが無い |
| `Tone.Transport` の残骸撤去 | 音の経路では使っていないので害は無い。触ると差分が読みにくくなる |

---

## 段 0. 修正前の実測 ✅

- [x] dev 実機 (`http://100.89.33.65:28080`、無認証) の `setono_hanayome.mid` (uuid `e38f60d9-…`、ch 10 ドラム 8 音・テンポ変更 44 回)
      をヘッドレス Chrome + CDP で開き、`AudioBufferSourceNode.start` / `OscillatorNode.start` / `queueWaveTable` を包んで予約時刻を取り、
      進捗バーの幅から再生ヘッドの位置を同じ時計で取って、**音と絵の差**・**ロード所要時間**・**Lite トラック数**を記録する。
      **結果**: ロード 11,759〜12,007 ms・Lite 11/11・ドラムプリセットは 404・音−絵 = **+100 ms** (旋律 93/93、ドラム 45/50)・
      Tone の `lookAhead` 0.1 / `now() − currentTime` = 0.100 を実機で確認。再生ヘッドの当てはめ誤差 3 ms。
      副産物: ロード中でも再生ボタンが押せ、押すと Lite で鳴り始め、ロード完了 (10 s 後) に `syncPlaybackPosition(0)` で曲頭へ戻る。
      ハーネスの罠: 進捗バーは rAF で読むと描画 1 回分 (≈50 ms) 遅れて +50 ms に見える。`clearRect` の中で読むと draw() と同じ瞬間になる。

## 段 1. 純関数の切り出しとテスト ✅

- [x] `Viewers/Audio/midiTiming.ts` を新設: `buildTempoMap` / `ticksToSeconds` / `secondsToTicks` / `bpmAtTick` を移す (中身は変えない)。
- [x] 同ファイルに `melodicPresetName(program)`、`drumPresetName(pitch, catalogKeys)`、`presetVariableName(...)`、`wafNoteDuration(...)` を足す。
- [x] 同ファイルに `PlaybackAnchor` (`positionSec` ⇄ `startedAtCtx`)、`songSecondsAt(anchor, ctxNow)`、
      `noteScheduleTime(anchor, startTimeSec, ctxNow, lateTolerance)` → 絶対時刻 | null (捨てる) を足す。
- [x] `__tests__/midiTiming.test.ts`: テンポマップの往復・同 tick 複数テンポは最後が勝つ・ドラム候補の優先順・
      開始位置ちょうどのノートが未来に予約される・許容を超えた過去は捨てる。17 件、コンテナの vitest で全緑、ホストの tsc も通過。

## 段 2. プリセットローダをプリセット単位に ✅

- [x] `loadWafPreset(player, ctx, url, varName)` (MidiDAWPlayer.tsx のモジュール関数): 既に `window[varName]` があれば script を挿さない、
      onerror → null、onload → `player.adjustPreset` → `loader.loaded(varName)` を 50 ms 間隔でポーリング、タイムアウト (15 s) → null。
- [x] コンポーネントのロード部を置き換えた。`Promise.all` の結果だけで `instrumentsRef` を埋め、後から書き換える経路は無い。
- [x] 検証: ソースフォントを CDP `Network.setBlockedURLs` で遮断すると **ロード 2,380 ms** (旧 10 s タイムアウト待ちが無い) で全 Lite になり、
      警告は `Soundfont preset … unavailable, using the synth voice for it` ×15。

## 段 3. ドラムを 1 音 1 ファイルに ✅

- [x] `MidiNote.presetName` を持たせ、ノート抽出時に決める (旋律は program、打楽器は pitch + `loader.drumKeys()`)。
- [x] `requiredPresets` / `liteSet` / スケジューラの `instrumentsRef` 参照を `note.presetName` に揃え、`getWAFInstrumentName` を消した。
- [x] 打楽器の WAF duration を `wafNoteDuration` (`Math.max(2, dur)`) に。
- [x] 検証: 実機で 17 プリセット (旋律 9 + `128{36,37,38,42,43,47,49,50}_0_SBLive_sf2`) が全部ロードされ、**Lite 0/11、ロード 2,511〜3,579 ms**。

## 段 4. 時計を 1 本に ✅

- [x] `syncPlaybackPosition` が `startedAtCtx = currentTime + START_LATENCY_SEC (0.05)` を置く。
      再開・シーク・ハンドオフ (`initialTick` / `initialPlaying`)・停止・ピアノロールクリックは `startPlayback` / `pausePlayback` / `seekToTick` の 3 つを通す
      (元は 4 か所に同じ手順が重複していた)。
- [x] スケジューラ本体を `pumpScheduler` としてコンポーネント関数に出し、interval (`useEffectEvent` 経由)・開始直後・再生中のシーク直後の 3 か所から呼ぶ。
- [x] 予約時刻は `noteScheduleTime` の戻り値を WAF・PolySynth・NoiseSynth の 3 経路で共通に使う。`Tone.now()` は消えた。
- [x] ロード完了時に既に再生中なら位置を 0 に戻さない (段 0 の副産物)。
- [x] 検証 (実機、修正後 2 回): 音−絵 = **0 ms** (WAF 旋律・打楽器とも中央値 0、p5/p95 0)。ソースフォント遮断の Lite でも **0 ms** (旋律 36/36)。
      再生開始 / tick 7200 へシーク / 一時停止 1.5 s / 再開 の各区間で期待オンセットの **100 % に 20 ms 以内の発音あり** (42/42、74/74、71/71)、
      二重発音なし。シーク直後の先頭 7 音は期待時刻 8.471 s に対して **0 ms**。

## 段 5. 検証 ✅

- [x] ホスト: `tsc -p tsconfig.app.json --noEmit` 通過。`eslint` は error 0、warning は元からある `no-explicit-any` 11 件 (修正前 13 件)。
- [x] コンテナ: `corepack pnpm test` 38 ファイル 482 件全緑。
- [x] dev 実機: 上記 (段 2〜4 の検証欄)。ハーネスは scratchpad の `midi-cdp.mjs` (Node 22 組み込み WebSocket + `google-chrome --headless=new`)。

## 段 6. 記録 ✅

- [x] `docs/AI/prs/midi-player-timing-2026-09-20.md` に前後の数値とともに記録。
- [x] この plan を `plan/done/` へ。research は「入れないもの」の残作業だけに縮めて `research/open/` に残す。
