# MIDI プレイヤーのタイミングが地味にずれる (2026-09-20)

調査だけ。直し方はここには書かない。

主因 2 本 (A: ドラム入り MIDI が全 Lite に落ちて 100 ms 遅れる、B: 開始・シーク直後の最初の音が遅れる) は
**2026-09-20 に修正済み** (`docs/AI/prs/midi-player-timing-2026-09-20.md`、方針は `docs/AI/plan/done/midi-player-timing-2026-09-20.md`)。
修正前の事実の記録は prs の「何が起きていたか」に移した。ここには 2026-09-20 の時点で残っていた事実を記録する。

**残りの 7 件は 2026-09-29 に処理した。** Set Tempo・Lite の一時停止・裏タブ・SMPTE は修正、Lite の 64 声上限・出力レイテンシ・Lite の打楽器の音色は行わない。
判断と理由は [plan/done/midi-player-timing-remaining-2026-09-29.md](../../plan/done/midi-player-timing-remaining-2026-09-29.md)、
実装記録は [prs/midi-player-timing-remaining-2026-09-29.md](../../prs/midi-player-timing-remaining-2026-09-29.md)。

## 残っていた事実 (2026-09-20 の時点)

- **(2026-09-29 修正)** **Set Tempo (BPM 入力) は効かない。** `applyBpm` は `Tone.Transport.bpm.value` を変えるだけ。音も再生ヘッドも
  事前計算の `tempoMap` (`startTimeSec`) と `PlaybackAnchor` を使っているので、Transport の bpm はどこにも効かない。
  `Tone.Transport` は start/pause/seconds を毎回同期しているが、音の経路では使っていない (残骸)。
  直すなら再生速度倍率 (`rate`) をアンカーに足す形になる (`songSecondsAt` と `noteScheduleTime` の 2 か所)。
- **(2026-09-29 修正)** **Lite の一時停止で最大 200 ms 分鳴り残る。** `cancelQueuedSounds` は WAF は `cancelQueue` (予約済みも全部止める) だが、
  Tone 側は `releaseAll()` だけ。先読みで予約済みの `triggerAttackRelease` は取り消されない。
  2026-09-29 の実測: 一時停止の後に予約済みの attack が鳴り、その音の長さだけ続いた (1.5 s 以上、RMS 7e-2)。200 ms では収まらない。
- **(2026-09-29 修正)** **タブが裏に回ると無音で進む。** Chrome は非表示タブの `setInterval` を 1 s 以上に絞る。200 ms の先読みを超えるので
  全ノートが許容 (50 ms) を過ぎて捨てられ、再生ヘッドだけ進む。
  2026-09-29 の実測: Chrome 139 は、一度音が出たページのタイマーを裏でも絞らない (25 ms のまま)。
  絞られるのは音が出る前に裏へ回ったとき (前奏の休符など) で、音が出ないので絞りも解けない。Worker のタイマーは裏でも絞られない。
  メインスレッドが 200 ms より長く止まったときも、同じく音を捨てて再生ヘッドだけ進む (700 ms で和音 8 音)。
- **(行わない)** **Lite は同時 64 声を超えると音を落とす** (`maxPolyphony = 64`、release 0.3 s の尾も数える)。
- **(行わない)** **出力レイテンシは補正していない。** `AudioContext.outputLatency` (実測 40 ms、Linux ヘッドレス) の分だけ音が絵より遅れるのは
  WAF 経路でも同じ。
  2026-09-29 の実測: Tone の `rawContext` は standardized-audio-context の包みで、`outputLatency` と `getOutputTimestamp` を持たない。
  `outputLatency` はヘッドレスで 1 秒ほどで 8〜48 ms を跳ぶ。
- **(2026-09-29 修正)** SMPTE 分割 (`ticksPerBeat` を持たない) の MIDI は `@tonejs/midi` の `ppq` が undefined になり、全部 NaN になるはず。
  手元に該当ファイルが無く見ていない。
  2026-09-29 に 25 fps × 40 の MIDI を作って確かめた: タイマー `NaN:NaN / NaN:NaN`、`midi.duration` NaN、WAF の例外 16 回、音 0。
- **(行わない)** **Lite の打楽器は全部ホワイトノイズ 1 種。** タイミングではなく音色の話。ドラムの WAF プリセットは修正で 1 音 1 ファイルになったので、
  ソースフォントが取れる環境ではもう聞こえない。

## 関係する場所

- `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx` … `applyBpm` / `cancelQueuedSounds` / `pumpScheduler`
- `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/midiTiming.ts` … `PlaybackAnchor` / `songSecondsAt` / `noteScheduleTime`
- `apps/frontend-web/public/WebAudioFontPlayer.js` … `cancelQueue` L1068

## 再現の目安

1. Set Tempo に別の値を入れる → 何も変わらない
2. ソースフォントが取れない環境 (外部サービス off) で再生中に一時停止 → 直後 0.2 s まで音が続く
3. 再生中にタブを裏へ → 戻ると再生ヘッドだけ進んでいる
