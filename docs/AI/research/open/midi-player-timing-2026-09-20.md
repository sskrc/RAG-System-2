# MIDI プレイヤーのタイミングが地味にずれる (2026-09-20)

調査だけ。直し方はここには書かない。

主因 2 本 (A: ドラム入り MIDI が全 Lite に落ちて 100 ms 遅れる、B: 開始・シーク直後の最初の音が遅れる) は
**2026-09-20 に修正済み** (`docs/AI/prs/midi-player-timing-2026-09-20.md`、方針は `docs/AI/plan/done/midi-player-timing-2026-09-20.md`)。
修正前の事実の記録は prs の「何が起きていたか」に移した。ここには**まだ直していない**事実だけを残す。

## 残っている事実

- **Set Tempo (BPM 入力) は効かない。** `applyBpm` は `Tone.Transport.bpm.value` を変えるだけ。音も再生ヘッドも
  事前計算の `tempoMap` (`startTimeSec`) と `PlaybackAnchor` を使っているので、Transport の bpm はどこにも効かない。
  `Tone.Transport` は start/pause/seconds を毎回同期しているが、音の経路では使っていない (残骸)。
  直すなら再生速度倍率 (`rate`) をアンカーに足す形になる (`songSecondsAt` と `noteScheduleTime` の 2 か所)。
- **Lite の一時停止で最大 200 ms 分鳴り残る。** `cancelQueuedSounds` は WAF は `cancelQueue` (予約済みも全部止める) だが、
  Tone 側は `releaseAll()` だけ。先読みで予約済みの `triggerAttackRelease` は取り消されない。
- **タブが裏に回ると無音で進む。** Chrome は非表示タブの `setInterval` を 1 s 以上に絞る。200 ms の先読みを超えるので
  全ノートが許容 (50 ms) を過ぎて捨てられ、再生ヘッドだけ進む。
- **Lite は同時 64 声を超えると音を落とす** (`maxPolyphony = 64`、release 0.3 s の尾も数える)。
- **出力レイテンシは補正していない。** `AudioContext.outputLatency` (実測 40 ms、Linux ヘッドレス) の分だけ音が絵より遅れるのは
  WAF 経路でも同じ。
- **未検証**: SMPTE 分割 (`ticksPerBeat` を持たない) の MIDI は `@tonejs/midi` の `ppq` が undefined になり、全部 NaN になるはず。
  手元に該当ファイルが無く見ていない。
- **Lite の打楽器は全部ホワイトノイズ 1 種。** タイミングではなく音色の話。ドラムの WAF プリセットは修正で 1 音 1 ファイルになったので、
  ソースフォントが取れる環境ではもう聞こえない。

## 関係する場所

- `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx` … `applyBpm` / `cancelQueuedSounds` / `pumpScheduler`
- `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/midiTiming.ts` … `PlaybackAnchor` / `songSecondsAt` / `noteScheduleTime`
- `apps/frontend-web/public/WebAudioFontPlayer.js` … `cancelQueue` L1068

## 再現の目安

1. Set Tempo に別の値を入れる → 何も変わらない
2. ソースフォントが取れない環境 (外部サービス off) で再生中に一時停止 → 直後 0.2 s まで音が続く
3. 再生中にタブを裏へ → 戻ると再生ヘッドだけ進んでいる
