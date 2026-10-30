# VideoPlayer の状態の持ち主を 1 つにした (S3、2026-10-30)

方針 [frontend-state-owners-2026-10-30.md](../plan/done/frontend-state-owners-2026-10-30.md) の S3。調査は [frontend-large-files-2026-10-18.md](../research/done/frontend-large-files-2026-10-18.md) の 3 節。
10-18 より後に、吹き替え・字幕の翻訳・ストーリーボードが入っている。全部読み直してから直した。
対象は `apps/frontend-web/src/components/FileExplorer/Viewers/Video/VideoPlayer.tsx`。

## 変えたこと

- 今の要素の持ち主を `activeSource` 1 つにした。
  - 書く関数は `selectSource` 1 つ (同期して読む ref `activeSourceRef` と state を一緒に書く)。
  - 3 つの写し (`activeSource`・`activeSourceRef`・`videoRef`) のうち `videoRef` は消し、今の要素は `activeVideo()` が 2 つの要素の ref から答える。写しを書く effect 2 つも消えた。
  - 初期値と effect が違う規則 (`sourceUrl` と `previewContentUrl`) で決めていたのを、`previewContentUrl` の 1 つにした。
- 時間・長さ・再生中は、`mirrorTime`・`mirrorDuration`・`mirrorPlaying` (と、全部をまとめる `mirrorElement`) だけが state に写す。
  - 要素のイベント (`play`・`pause`・`timeupdate`・`durationchange`)、自分で動かした後 (シークは `seekTo` 1 つ)、要素を切り替えた後の 3 つの入口。
  - `currentTime` を書く所は 8 か所から 3 つの入口になった。
- 音量と速さは、1 つの effect だけが両方の要素に書く。
  - 長押しの 2 倍速は速さの一部 (`speedBoostActive ? 2 : playbackRate`) にした。押している間に切り替えても、離した後に選んだ速さへ戻る。長押しの前の速さを覚える欄 (`previousRate`) と、速さの ref (`playbackRateRef`) は消えた。
  - `applyVolume`・`selectPlaybackRate`・長押しの始めと終わり・原寸への切り替えが、要素に直接書くのをやめた。
- 呼び手のいない `onPlayStateChange`・`onVolumeChange`・`initialVolume` と、`deferOriginalLoad` (オーバーレイが常に false を渡していた。ほかの呼び手は渡さない) と、その届かない枝 (`resolveUrl` の空を返す枝) を消した。呼び手が無いことは `grep` で確かめた。オーバーレイの `deferOriginalLoad: false` の 1 行も消した。
- 細い幅の判定を、自分の `ResizeObserver` の代わりに `useElementWidth` にした (`width > 0 && width < NARROW_BREAKPOINT`、`EcadPreview` と同じ)。
  - jsdom には `ResizeObserver` が無いので、`VideoPlayer.attach.test.tsx` に他の試験と同じ模擬を足した。

## 挙動が変わった所

- 長押しの間に速さのメニューで速さを選ぶと、前は離したときに長押しの前の速さへ戻っていた (選んだ速さは捨てられた)。今は選んだ速さになる。
- `durationchange` で長さが NaN のとき、前は NaN を表示用の state に入れていた。今は 0 にする (最初の読み込みの経路と同じ)。
- 細い幅かどうかの測りは、最初の描画の前の測りから、描画の後の測りになった。最初の 1 フレームは「広い」として描かれうる (`EcadPreview` など `useElementWidth` を使う他のビューアと同じ)。

## 確かめ方

- `tsc -p tsconfig.app.json --noEmit` と、触ったファイルの eslint が通る (新しい `eslint-disable` は無い)。
- `src/components/FileExplorer/Viewers/Video` の vitest 46 件が通る。
- e2e の画面の比較 (前 = 着手時の HEAD、後 = 作業ツリー): `vwa-video`・`vwa-video-skip`・`vwa-video-seek-preview`・`vwa-video-speed`・`vwa-video-transcript`・`vwa-video-subtitle-translate`・`vwa-video-preview-source`・`ex-sidebar-video`・`vwa-mpegts` の 9 場面が TOTAL 0。
- 台本 `e2e/checks/preview.mjs` の `player-keys`・`attached-sources` が通る (同時に別のセッションが Chrome を動かしていた間は `attached-sources` が「preview did not open」で落ちた。前の版も同じに落ち、負荷が引いてから両方通った)。
- 速さと音量を要素から読む一時の台本 (コミットしない) を前後の版で流し、結果が同じ: 速さ 1.5 を選ぶと `playbackRate` が 1.5、ミュートで `muted` が true・`volume` が 0、`currentTime` を動かすと表示が `0:01 / 0:04`。

## 残ったこと

- ファイルが変わったときの effect (`[fileUuid]` の初期化など) は、今の呼び手では最初の 1 回だけ走る。方針の行に無いので、そのままにした。
- 長押し・ダブルタップの途中の状態 (`gestureRef`)、メニューの開閉、外を押して閉じる effect 2 つは、調査が「持ち主が決まっている」としたのでそのまま。
