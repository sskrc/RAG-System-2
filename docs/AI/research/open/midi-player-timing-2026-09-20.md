# MIDI プレイヤーのタイミングが地味にずれる (2026-09-20)

調査だけ。直し方はここには書かない。

## 症状

`MidiDAWPlayer` (ピアノロール付き MIDI 再生) で、音が再生ヘッドや他の音に対してわずかにずれて聞こえる。
「壊れている」ほどではなく「地味におかしい」程度。

## 結論

ずれている。原因は独立した 2 本で、どちらも初回コミット (`ee739e2`) から。

| # | 何がずれるか | 量 | いつ起きるか |
| --- | --- | --- | --- |
| A | **音全体が再生ヘッドより遅れる** | 一律 100 ms | ドラム (ch 10) を含む MIDI ほぼ全部。ドラム無しなら起きない |
| B | **再生開始・シーク直後の最初の音だけ遅れる** | 25〜50 ms (50 ms 超は鳴らずに捨てられる) | 常に。WAF でも Lite でも |

定常状態の WAF (WebAudioFont) 経路は `audioContext.currentTime + when` で 200 ms 先読みしているので、
それ自体は正確。テンポマップ (`buildTempoMap` / `ticksToSeconds` / `secondsToTicks`) も正しい。
同 tick に複数テンポがあれば最後が勝ち、MIDI の意味通り。

## A. ドラム入り MIDI では全トラックが Lite に落ち、Lite は 100 ms 遅い

4 段の連鎖。

### A-1. ドラムのプリセット名が既定ホストに存在しない

`getWAFInstrumentName(_, isPercussion = true)` は `12835_0_GeneralUserGS_sf2_file` を返す
(MidiDAWPlayer.tsx L108)。WebAudioFont の命名は `128` + `<ノート番号>_<variant>_<sf2 名>` で、
1 ファイル = 1 打楽器 (`drumInfo` / `drumKeys`、public/WebAudioFontPlayer.js L662, L702)。
カタログ (`drumKeys`) に GeneralUserGS 系のドラムは **0 件**。

```
$ curl -sI https://surikov.github.io/webaudiofontdata/sound/12835_0_GeneralUserGS_sf2_file.js | head -1
HTTP/2 404
$ curl -sI https://surikov.github.io/webaudiofontdata/sound/12835_0_Chaos_sf2_file.js | head -1
HTTP/2 200
```

(2026-09-20 確認。メロディ側 `XXX0_GeneralUserGS_sf2_file` は 128 プログラム全部カタログにある。)

### A-2. WAF ローダは 404 を検知せず、1 つ欠けると全員の待ちが解けない

`WebAudioFontLoader.startLoad` (L176) は `<script>` を挿すだけで `onerror` を付けない。
`waitLoad(cb)` (L242) は **自分のプリセットではなく全体の** `progress() >= 1` を 333 ms ごとに見る。
`progress()` は `cached` に未ロードが 1 つでもあると 1 未満を返す。

→ 404 が 1 つあると、**正常にロードできたメロディ楽器のコールバックも永久に呼ばれない**。

### A-3. コンポーネント側の 10 s タイムアウトが全プリセットを null にする

MidiDAWPlayer.tsx L878〜L916。プリセットごとに 10 s の `setTimeout` があり、発火すると
`instrumentsRef.current[name] = null` にして resolve する。A-2 でコールバックが来ないので
**全部がここに落ちる**。`window._tone_XXX` にはロード済みのプリセットが居るのに使われない。

結果:
- ドラム入り MIDI はロード完了 (再生可能) まで **必ず 10 s** かかる
- `liteSet` に全トラックが入り、全部 Tone.PolySynth (square) + NoiseSynth で鳴る
- 「Lite」表示が全トラックに付く

### A-4. Lite 経路は `Tone.now()` で鳴らすので 100 ms 遅い

| 経路 | 発音時刻の基準 | lookAhead |
| --- | --- | --- |
| WAF (`queueWaveTable`、L1103) | `actx.currentTime + when` | 足さない |
| 再生ヘッド (`getPlaybackSeconds`、L321) | `Tone.context.currentTime` | 足さない |
| Lite 打楽器 (`NoiseSynth`、L1118) | `Tone.now() + when` | **+0.1 s** |
| Lite 旋律 (`PolySynth`、L1127) | `Tone.now() + when` | **+0.1 s** |

`Tone.now()` は `context.currentTime + lookAhead` (tone 15.1.22、
`build/esm/core/context/Context.js` L329)。既定 `lookAhead` は 0.1 (同 L80)。
`Tone.context.currentTime` は生の値 (同 L171)。アプリ側で lookAhead を触っている箇所は無い
(`grep lookAhead src` 0 件)。

→ Lite で鳴る音は、再生ヘッドが通過してから 100 ms 後に鳴る。A-3 で全部 Lite なので
**音同士は揃ったまま、絵と音が 100 ms ずれる**。

### A の派生

- 管理画面で外部サービス `soundfont` を切っている環境も、同じ理由で全 Lite = 100 ms 遅れ。
- 「Force Lite」トグルも同じ。
- ネットワークが遅くて 10 s を超えてからロードが完了した楽器は、`waitLoad` のコールバックが
  遅れて走って `instrumentsRef` に入るので、**再生中にその楽器だけ WAF に切り替わり 100 ms ずれが途中で消える**。
  (A-1 の 404 がある限り A-2 でコールバックは来ないので、実際には 404 が無い構成だけで起きる。)
- 仮に `12835` が存在しても 1 ファイル = ノート 35 (バスドラ) 1 個なので、`findZone` (L1050) が
  ゾーンを見つけられず最後のゾーンで代用し、**全打楽器がバスドラの音程変換**になる設計。
  タイミングではなく音色の話だが、ドラム名の直し方に効くので書き残す。

## B. 開始・シーク直後の最初の音が 25〜50 ms 遅れる

スケジューラは `setInterval(25 ms)` で 200 ms 先読み (L1044〜L1045)。`isPlaying` state の
effect の中で起動する。

1. クリック時に `playbackStartedAtSecRef = Tone.context.currentTime` が確定する
2. `setIsPlaying(true)` → React が commit → effect で `setInterval` 開始 → 最初の発火は **≥ 25 ms 後**
3. 開始位置ちょうどのノート (曲頭の tick 0、拍にぴったり合わせたシーク先) は
   `when = startTimeSec - nowSec = -(経過時間)` になる
4. `when < -0.05` は skip (L1077)。それ以外は `Math.max(0, when)` = 「今」鳴らす = 経過分だけ遅れる

初回再生は `await Tone.start()` を挟むので `setIsPlaying` がイベントの外になり、React の更新が
非同期になる分さらに遅れやすい (50 ms を超えると頭の音が鳴らない)。2 回目以降はクリックイベント内で
同期 commit されるので 25〜30 ms 程度。

定常状態のノートは 0〜200 ms 先に正確に予約されるので、この遅れは**最初の一発だけ**。

## C. タイミングに関係するが主因ではない事実

- **Set Tempo (BPM 入力) は効かない。** `applyBpm` (L349) は `Tone.Transport.bpm.value` を変えるだけ。
  音も再生ヘッドも事前計算の `tempoMap` (`startTimeSec`) を使っているので、Transport の bpm は
  どこにも効かない。`Tone.Transport` は start/pause/seconds を毎回同期しているが、音の経路では使っていない
  (残骸)。
- **Lite の一時停止で最大 200 ms 分鳴り残る。** `cancelQueuedSounds` (L311) は WAF は `cancelQueue`
  (予約済みも全部止める) だが、Tone 側は `releaseAll()` だけ。先読みで予約済みの
  `triggerAttackRelease` は取り消されない。
- **タブが裏に回ると無音で進む。** Chrome は非表示タブの `setInterval` を 1 s 以上に絞る。200 ms の
  先読みを超えるので全ノートが `when < -0.05` で skip され、再生ヘッドだけ進む。
- **Lite は同時 64 声を超えると音を落とす** (`maxPolyphony = 64`、release 0.3 s の尾も数える)。
  密な曲で「抜ける」のはこれ。
- **出力レイテンシは補正していない。** `AudioContext.outputLatency` (Linux で数十 ms) の分だけ
  音が絵より遅れるのは WAF 経路でも同じ。A の 100 ms とは別枝。
- **未検証**: SMPTE 分割 (`ticksPerBeat` を持たない) の MIDI は `@tonejs/midi` の `ppq` が undefined に
  なり、全部 NaN になるはず。手元に該当ファイルが無く見ていない。

## いつから

初回コミット `ee739e2` から (`git log -S"12835_0_GeneralUserGS"`、`-S"Tone.now() + Math.max"` とも)。
最近の変更 (スタイル語彙化、hooks lint) はこのファイルの音の経路を触っていない。

## 関係する場所

- `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx`
  … `getWAFInstrumentName` L108 / `cancelQueuedSounds` L311 / `getPlaybackSeconds` L321 /
  `applyBpm` L349 / プリセットロードと 10 s タイムアウト L878〜L916 / スケジューラ L1041〜L1141
  (`when < -0.05` L1077、WAF L1103、`Tone.now()` L1118・L1127)
- `apps/frontend-web/public/WebAudioFontPlayer.js`
  … `startLoad` L176 / `loaded` L215 / `waitLoad` L242 / `drumKeys` L662 / `drumInfo` L702 /
  `queueWaveTable` L877 / `findZone` L1050 / `cancelQueue` L1068
- `apps/frontend-web/src/config/externalServices.ts` … `soundfontUrl` 既定 (`surikov.github.io/webaudiofontdata/sound/`)
- `node_modules/tone/build/esm/core/context/Context.js` … `now()` L329 / `currentTime` L171 / `lookAhead` 既定 L80

動作テストは無い。`MidiDAWPlayer` の名前が出る `*.test.*` は theme の走査テスト 2 件だけで、
テンポマップやスケジューラの単体テストは 0 件。

## 再現の目安

1. ch 10 にドラムがある MIDI を開く → ロードに 10 s かかり、全トラックに Lite 表示 → 音が絵より遅れる (A)
2. ドラムの無い MIDI を開く → 数秒でロード、Lite 無し → 曲頭の音だけ気持ち遅い (B)
3. Set Tempo に別の値を入れる → 何も変わらない (C)
