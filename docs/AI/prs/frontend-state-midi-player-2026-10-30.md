# MidiDAWPlayer の再生の状態の持ち主を 1 つにした (S1、2026-10-30)

方針 [frontend-state-owners-2026-10-30.md](../plan/done/frontend-state-owners-2026-10-30.md) の S1。調査は [frontend-large-files-2026-10-18.md](../research/done/frontend-large-files-2026-10-18.md) の 1 節。
対象は `apps/frontend-web/src/components/FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx` と `MidiDAWPlayer.module.css`。時計は `PlaybackAnchor` の 1 本のまま (`Tone.now()` は使わない)。

## 変えたこと

- 時計と「再生中か」を動かす関数を、`playback` の操作の集まりにまとめた。
  - `seek`・`pause`・`finish`・`stop`・`start`・`setRate`・(読み込みの 2 つ) `resetTempo`・`rewind`。
  - 「再生中か」は `setPlaying` だけが書く (ref と state を一緒に)。前は `pausePlayback`・`startPlayback`・曲の終わりの `draw`・`stopPlay` の 4 か所が両方を書き、effect がもう一度 state から ref へ写していた。その effect は、再生が始まったときに描画の輪を始めるだけにした。
- 曲の終わりと停止は、一時停止の手順 (`haltAt`) を呼ぶ。`pause`・`finish`・`stop` は、止める位置が違うだけである。
  - `stop` は前は `seek(0)` を通り、止めた後に予定の音を消して合成音を 1 回作り直していた。今は `haltAt(0, 0)` の 1 回。
  - 曲の終わりの手書き (予定の音を消す・時計を止める・位置を直す・`isPlaying` を false にする) を消した。
- 鳴らすトラック (`enabledTracks`) は、`commitEnabledTracks` だけが ref と state を書く。読み込み・トラックの切り替え・「ミックス」ボタンの 3 か所が、それぞれ両方を書いていた。`toggleTrack` は、`setState` の更新関数の中で ref を書くのをやめ、ref の今の値から次の集合を作る。
- 鍵盤の高さ (`keyHeight`) の state を消した。ref が持ち主で、`applyView` が `--key-height` (ロールの箱の CSS 変数) を書く。
  - 鍵の行の高さと、スクロールの幻の箱の高さ (`calc(128 * var(--key-height))`) は CSS が持つ。前は `applyView` が幻の箱へ直接書き、style の prop からもう一度書いていた。
  - 鍵盤の列の高さが同時に変わるので、再描画の後でスクロール位置を直す layout effect も消した。
- 書くだけで読まれない `notesRef` を消した。

## 挙動が変わった所

- 見た目と音は変わらない。鍵盤の列が拡大の中で同時に伸びるため、拡大の直後に鍵盤列のスクロール位置が一瞬縮められることがなくなった。

## 確かめ方

- `tsc -p tsconfig.app.json --noEmit` と、`MidiDAWPlayer.tsx` の eslint が通る (`any` の警告は元からの 10 件のまま、新しい `eslint-disable` は無い)。
- vitest `Viewers/Audio` と `src/styleConventions` 周りが通る。全件の vitest で落ちる 3 件は、別のセッションが作業中の `ChatThreadView.tsx` と `PersonDetailView.tsx` の指摘で、このコミットの外。
- e2e の画面の比較 (前 = 着手時の HEAD、後 = 作業ツリー): `vwa-midi`・`vwa-midi-offline`・`vwa-midi-wave`・`vwa-midi-bpm`・`vwa-musicxml-daw` が TOTAL 0、PNG も全部同じ。
- 操作の台本 (一時、コミットしない) を前後の版で流し、同じ結果:
  - 鍵の拡大・縮小で幻の箱の高さが 1792 → 1984 → 1600 (14 → 15.5 → 12.5px)、鍵盤列と本体のスクロール位置が等しい。
  - 再生 → 一時停止 (止まったまま動かない) → 停止 (0:00 に戻り、スクロールが 0)。
  - トラックの切り替え・Shift で単独・ミックスで全部入り。
  - 曲の終わり近くから再生して終わりで止まり (`再生` に戻り、`14 / 14`)、もう一度押すと頭から始まる。
  - BPM を 240 にすると 2 倍の速さで進み、再生中に 60 にしても位置が跳ばない。
- 音と絵のずれを測る CDP の時間の検証 (記憶 `midi-player-timing-harness.md`) は、道具が手元に残っていないので流していない。予定の算術 (`midiTiming.ts`・`pumpScheduler`・`draw` の時計の読み方) には触っていない。

## 残ったこと

- `soundfontBase`・`userForcedLite`・音色を ref に写す effect (0.2 の「写し方が 2 通り」) は、方針の行に無いのでそのままにした。
- 鍵盤の列とロールの縦スクロールを互いの `onScroll` が書く所、`compact` の分岐は、持ち主が決まっているか別の段 (E2) の対象。
