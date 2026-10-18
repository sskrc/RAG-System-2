# フロントエンドの大きいファイル 7 つ: 状態の持ち主 (2026-10-18)

[frontend-structure-followups-2026-10-15.md](../../plan/done/frontend-structure-followups-2026-10-15.md) の段 F1 の調査である。28 の対象の外にあった大きいファイル 7 つを読んだ。行数は見ていない。見たのは次の 4 つである。

- 状態の持ち主: 書く所が複数ある state、親と子の両方にある state、古い閉包を避けるために ref に写した state
- 戻す effect: props から state を書く effect、state を別の state に写すだけの effect、互いに打ち消す effect
- 親子の往復: 子が上げた値を親がそのまま返すもの、2 つの写しを合わせるためだけの callback
- 1 つの持ち主にまとまっていないものと、今のままでよいもの

直し方は書かない。方針は別の文書にする。

行の番号は 2026-10-18 の ced2c668 の作業ツリーのものである。`Dashboard.tsx` と `SharedView.tsx` は、別のセッションがコミット前に書き換えている途中だった (前者は生成された型への置き換え、後者は段 C1)。ディスクにある形で読んだ。

7 つのファイルは全部読んだ。呼び手と、判断に要った周り (`FullPreviewOverlay.tsx`・`usePhotoRotation.ts`・`previewMediaSources.ts`・`useCanvasViewport.ts`・`useElementWidth.ts`・`FusePerformancePanel.tsx`・`useExplorerView.ts`) も読んだ。

---

## まとめ

| ファイル | 判定 | 一言 |
| --- | --- | --- |
| `FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx` | 持ち主の問題がある | 再生の状態 (再生中か・時計・位置) を 7 つの関数と 1 つの effect が書く。曲の終わりと停止は一時停止の手順を写す |
| `FileExplorer/ZoomablePreviewImage.tsx` | 持ち主の問題がある | 拡大と位置を ref と state に 2 重に書く所が 6 つある。表示する src を描画と effect の 2 か所で決める。回したときに 2 つの effect が拡大を決める |
| `FileExplorer/Viewers/Video/VideoPlayer.tsx` | 持ち主の問題がある | 今の要素が 3 つの写しにある。要素の値の写し (時間) を書く所が 8 つある。音量と速さを要素に 2 回書く。相手のいない props が 3 つある |
| `Dashboard/Dashboard.tsx` | 持ち主の問題がある (1 か所、小さい) | バックエンドが生きているかを、SSE と 15 秒ごとの読み込みの 2 つが書く。ほかは 1 つずつ持ち主がある |
| `FileExplorer/Viewers/Specialized/GeoMapPreview.tsx` | 持ち主の問題がある | 「全体を収める視点」を描画・effect・ボタンの 3 か所が決め、2 つの ref で守る。生のテキストを 2 つ持つ |
| `FileExplorer/Viewers/Specialized/EcadPreview.tsx` | 持ち主の問題がある | 描画の荷 (`drawRef`) が state 6 つの手書きの写しで、書く所が 13、写す effect が 2 つある。種の値が 3 通りある |
| `pages/SharedView.tsx` | 持ち主の問題がある | 開いているフォルダを 3 つで持つ。一覧がどのフォルダの物かを持たない。パスワードを入れ直すと根に戻る。開いているページを state とスクロール位置の 2 つで持つ |

7 つとも持ち主の問題があった。`Dashboard.tsx` の問題は 1 か所で、ファイルを分けても変わらない。

---

## 0. 7 つに共通の事実

### 0.1 プレビューの中身はファイルごとに作り直される

- プレビューのカードは `actualFileUuid` を key にした `motion.div` である (`FullPreviewOverlay.tsx:614`)。ビューアはどれもこの中に描かれる。
  - 登録表のビューア (`RegistryViewerHost`) は、プレビューの中でしか描かれない。`GzipPreview` の中のビューアも同じカードの中にある。
  - `ZoomablePreviewImage` には、自分にも同じ値の key が付く (`FullPreviewOverlay.tsx:542`)。
  - `VideoPlayer` の呼び手 3 つ (オーバーレイ `:537`、`MpegtsPlayer.tsx:23`、`PlaylistPreview.tsx:67`) も、この中にある。
- このため、今の呼び手では、MIDI・画像・動画・地図・ECAD のビューアが開いている間に、ファイルを指す props (`fileUuid`・`filename`・`sourceKey`) は変わらない。
- ファイルが変わったときのための初期化は、最初の 1 回にだけ走る。そのときは初期値を初期値で上書きする。
  - `VideoPlayer.tsx:643-652`・`:660-662`、`GeoMapPreview.tsx:771-779`、`EcadPreview.tsx:146-156`。
- 同じファイルのまま変わる props はある。画像の `previewSrc`・`originalSrc`・`deferOriginalLoad` (プレビューの用意ができた・写真の記録が届いた) である。
- 段 E1 の確認 ([prs/frontend-dead-wiring-2026-10-18.md](../../prs/frontend-dead-wiring-2026-10-18.md)) と同じ事実である。

### 0.2 「effect を作り直さずに最新の値を読む」書き方が 2 通りある

- ref に写す effect と、`useEffectEvent` の 2 通りである。同じファイルの中で混ざる。
  - MIDI: ref への写しが 3 つ (`MidiDAWPlayer.tsx:286-288`・`:317-319`・`:324-328`)。`useEffectEvent` が 3 つ (`:883`・`:901`・`:1239`)。
  - 画像: ref への写しが 5 つ (`ZoomablePreviewImage.tsx:186-204`)。`useEffectEvent` が 3 つ (`:958-960`)。
  - 動画: ref への写しだけ (`VideoPlayer.tsx:627-629`・`:654-656`)。
  - ECAD: ref への写し (`EcadPreview.tsx:474`)。

---

## 1. `MidiDAWPlayer.tsx`

描画 (`draw`) と音の予定 (`pumpScheduler`) は React の外で回る。`draw` の rAF の輪は、始めたときの `draw` を呼び続ける (`:875`)。だから `draw` が読む値は ref に置く。ref が多いこと (35) は、この作りから来る。

### 持ち主

- **再生中か (`isPlaying`) が state と ref の 2 つにある。**
  - 書く所は 4 つで、どれも ref と state の両方を書く。
    - `pausePlayback` (`:554-555`)
    - `startPlayback` (`:571-572`)
    - 曲の終わりを見つけた `draw` (`:742-743`)
    - `stopPlay` (`:1310-1311`)
  - effect (`:886-891`) が state から ref へもう一度写す。ref は書き手が先に書いている。この effect が実際にしているのは、描画の輪を始めることである。
- **時計と位置を動かす関数が 7 つある。** `anchorRef`・`tickRef`・`scheduledUntilSecRef`・`nextNoteIndicesRef`・予定した音を、それぞれが一部ずつ書く。
  - `syncPlaybackPosition` (`:422-431`)
  - `seekToTick` (`:538-544`)
  - `pausePlayback` (`:547-557`)
  - `startPlayback` (`:562-575`)
  - `changePlaybackRate` (`:585-598`)
  - `pumpScheduler` の追いつき (`:460-461`)
  - 読み込みの終わり (`:962`・`:1200-1203`)
- **曲の終わりと停止は、一時停止の手順を写している。**
  - 曲の終わり (`draw` の `:737-745`) は、予定の音を消す・時計を止める・位置を直す・`isPlaying` を false にする、を位置を曲の長さにして書き直す。`pausePlayback` と同じ手順である。
  - `stopPlay` (`:1309-1314`) は `pausePlayback` を呼ばない。`isPlaying` を自分で false にしてから `seekToTick(0)` を呼ぶ。
- **鳴らすトラック (`enabledTracks`) が state と ref の 2 つにある。** 書く所は 3 つで、どれも両方を書く。
  - 読み込み (`:1136-1137`)
  - `toggleTrack` (`:1284-1306`)。ref は `setState` の更新関数の中で書く (`:1304`)。
  - 「全部」のボタン (`:1634-1636`)
- **鍵盤の高さ (`keyHeight`) が state と ref の 2 つにある (`:330-331`)。**
  - `applyView` (`:636-640`) が両方を書く。
  - 鍵盤の列は再描画の後でしか伸びない。拡大の中で書いたスクロール位置は縮められる。layout effect (`:719-721`) が後から直す。
  - ゴーストの高さは、`applyView` が直接 (`:638`) と、style の prop (`:1590-1592`) の 2 か所から書かれる。
- 鍵盤の列とロールの縦のスクロールは、互いの `onScroll` が相手を書く (`:1537-1539`・`:1561-1564`)。`applyView` (`:643-644`) と layout effect (`:720`) も書く。
- 設定の写し方が 2 通りある (0.2)。
  - `soundfontBase` (`:285-288`)・`userForcedLite` (`:317-319`、ref の宣言は後ろの `:351`)・音色 (`:323-328`) は effect で ref に写す。
  - 音量は `useEffectEvent` で読む (`:901`・`:916`)。
  - `pumpScheduler` は `useEffectEvent` を通して呼ばれる (`:1239`)。読む値は ref である。

### 使われないもの

- `notesRef` (`:343`) は書く (`:1118`) だけで、読む所が無い。

### 今のままでよいもの

- 読み込み (`:902-1223`) は 1 つの effect で、ファイルの props だけを依存に持つ。音量は `useEffectEvent` で読み、つまみを動かしても読み直さない。
- 拡大とピンチ (`:619-715`) は `applyView` 1 か所に集まる。計算は `midiZoom.ts` にある。
- 予定の輪 (`:1240-1256`) は、再生を始めるたびに 1 回つなぐ。
- BPM・波形・ADSR の欄の開閉は、その場の UI の state で、書く所は 1 つずつである。
- `compact` の分岐 (`:1332-1431`) は、BPM の欄を全画面の分 (`:1479-1512`) と同じ形でもう一度書く。`compact` は段 E2 の対象である。

### 分けるべきか

持ち主の問題は再生の状態にある。再生中か・時計・位置は 7 つの関数と 1 つの effect に分かれて書かれ、曲の終わりと停止は一時停止の手順を写している。持ち主の観点で、このまとまりを分ける理由がある。描画・読み込み・拡大は、それぞれ持ち主が決まっている。

---

## 2. `ZoomablePreviewImage.tsx`

呼び手は `FullPreviewOverlay` の 1 つだけである (`FullPreviewOverlay.tsx:541-557`)。ファイルの uuid を key と `sourceKey` の両方に渡す (`:542-543`)。

### 持ち主

- **拡大 (`zoom`) と位置 (`offset`) を、ref と state の両方に書く。**
  - 写す effect がある (`:186-192`)。それでも書き手は全部、ref と state を自分で両方書く。
  - `zoom` を書く所:
    - 描画中の初期化 (`:143`)
    - 回転の effect (`:319`・`:321`)
    - 原寸の読み込み (`:600`・`:603`)
    - 収める layout effect (`:675`・`:678`)
    - `updateZoom` (`:753-754`)
    - 初期化の effect は ref だけを書く (`:219`)。
  - `offset` を書く所: 同じ所 (`:144`・`:320`/`:322`・`:601`/`:604`・`:681-682`・`:689-690`・`:760-761`・`:220`) と、`commitOffset` (`:707-708`)。
- **寸法 (`naturalSize`) の ref と state は、中身が違う。**
  - state は回す前の寸法 (`:111`)、ref は回した後の寸法 (`:98`) を持つ。
  - ref を書く所は 5 つある: 写す effect (`:194-196`)、初期化 (`:221`)、読み込み済みの確認 (`:560`)、原寸の読み込み (`:602`)、`<img>` の `onLoad` (`:1297`)。
- **画像が読めた (`imageLoaded` と `naturalSize`) を書く所が 3 つあり、同じことをする。**
  - 読み込み済みの確認の effect (`:555-563`)、原寸の `onload` (`:605`・`:609`)、`<img>` の `onLoad` (`:1296-1299`)。
  - 確認の effect は `imageLoaded` を依存に持つ。コメント (`:551-554`) のとおり、描画中の初期化 (`:145`) が false にしたものを、同じ src のまま読み終わっているときに true に戻す。初期化を戻すための effect である。
  - 依存に `rotationDegrees` もある。回すたびに、同じ寸法の新しいオブジェクトを `naturalSize` に入れ直す (`:561`)。これで再描画がもう 1 回起き、収める layout effect がもう一度走る。
- **表示する src (`displaySrc`) を、描画中の初期化と effect の 2 か所が props から決める。**
  - 描画中の初期化 (`:151`) は `previewSrc ?? (deferOriginalLoad ? null : originalSrc)` にする。
  - 差し替えの effect (`:565-667`) は、原寸を求められていないとき、同じ値を 3 つの枝 (`:627-659`) で決め直す。effect は `displaySrc` を依存に持ち、自分で書く。
  - 原寸を求められているときは、先読みを ref に置く (`:574-579`)。state を書いても effect が作り直されないようにするためである (コメント `:572-573`、eslint-disable `:580`)。
- **`isSourceSwapping` は true にならない。** `setIsSourceSwapping` は 8 か所あり、全部 false を書く (`:147`・`:608`・`:616`・`:634`・`:644`・`:659`・`:1302`・`:1312`)。読むのは読み込み中の覆い (`:1270`) だけである。
- **回したときに、2 つの effect が拡大を決める。**
  - 回転の effect (`:300-328`) は、回す前の拡大と新しく収める拡大の比を `startScale` にして、見た目の大きさをつなぐ (コメント `:295-299`)。
  - 収める layout effect (`:669-692`) も、寸法が変わると拡大を収める値にする。
  - layout effect は先に走る。利用者が拡大していないときは、`zoomRef` が先に新しい値になる (`:675`)。回転の effect はその値を「回す前の拡大」として読む (`:310`) ので、`startScale` は 1 になる。コードの順からはこうなる。画面では確かめていない。
- **ファイルごとの初期化が 3 つに分かれる。**
  - state は描画中 (`:134-153`)、ref と動きの値は effect (`:218-229`)、長押しの時計は `sourceKey` だけを依存にする別の effect (`:231-233`)。
  - 呼び手は `sourceKey` と同じ値を key に渡す。`sourceKey` が変わるときは部品ごと作り直される。描画中の初期化が働くのは、同じファイルで src が変わるときだけである (0.1)。
- 角度と器の大きさも effect で ref に写す (`rotationDegreesRef` `:198-200`、`containerSizeRef` `:202-204`)。`containerSizeRef` は `ResizeObserver` の中でも直接書く (`:527`)。

### 親子の往復

- **原寸の読み込み。** プレビューが読めないと `onLoadOriginal` を呼ぶ (`:1306-1307`)。オーバーレイは `originalRequestedFor` を書き (`FullPreviewOverlay.tsx:200`)、`loadOriginalRequested` としてまた渡す (`:547`)。
  - この旗はオーバーレイ自身も使う (`previewMediaSources` の `originalRequested`、`:341`。「原寸を読む」のメニューを隠す)。往復だが、写しが 2 つあるわけではない。
- **回転。** `onRotateCommit` で上げ、確定した角度を `rotationDegrees` で受ける (`:73-74`・`:289`)。途中の角度は動きの値に置き、親に渡さない。持ち主は親 (`usePhotoRotation`) で、問題は無い。
- **OCR。** `onRequestOcrMetadata` で求め、届いた `ocrMetadata` で、押した所の選択を effect が決める (`:510-516`)。押した所は ref に置く (`:104`)。

### 今のままでよいもの

- OCR の選択 (`ocrSelectionActive`・`selectedRegionId`・`copyState`) は、この部品だけが書く。消えた領域の選択は描画中に外す (`:174-176`)。
- ジェスチャの途中の状態は、ref に 1 つずつある (`touchGestureRef`・`mouseDragCleanupRef`・`longPress*`)。ポインタとマウスの 2 系統 (`:991-1061`・`:1073-1130`) は同じ形の手続きを 2 回書くが、持ち主は同じである。

### 分けるべきか

持ち主の問題がある。2 つのまとまりに、持ち主が 1 つずつ無い。

- 拡大と位置: ref と state の 2 重、書く所 6 つ、収める effect と回転の effect の順。
- 表示する src と読めたかどうか: 描画と effect の 2 か所で決め、書く所が 3 つあり、初期化を戻す effect がある。

OCR の選択とジェスチャは、持ち主が決まっている。

---

## 3. `VideoPlayer.tsx`

呼び手は 3 つ (オーバーレイ・`MpegtsPlayer`・`PlaylistPreview`) で、どれもファイルごとに作り直される中にある (0.1)。

### 持ち主

- **今の要素が 3 つの写しにある。** `activeSource` (state、`:139`)、`activeSourceRef` (`:142`)、`videoRef` (要素を指す、`:119`)。
  - 書く所は 3 つで、どれも 3 つを書く: 源の初期化の effect (`:192-197`)、写す effect (`:211-214`)、原寸への切り替え (`:614-616`)。
  - 初期値は `sourceUrl` から決める (`:139`・`:142`)。effect は `previewContentUrl` (attach があれば空、前後の空白を除く、`:180`) から決める (`:193`)。2 つの決め方が違い、マウントの直後に effect が書き直す。
- **要素の値の写し (`currentTime`・`duration`・`playing`) を書く所が多い。** 正は video 要素である。
  - `currentTime` は 8 か所: 源の初期化 (`:207`)、文字起こしからの移動 (`:270`)、`skipBy` (`:279`)、`seekToFraction` (`:299`)、`stepFrame` (`:311`)、原寸への切り替え (`:617`)、`timeupdate` (`:732`)、外からの移動の要求 (`:773`)。シークバーは要素だけを書く (`:974-976`)。
  - `duration` は `:208`・`:619`・`:733`。`playing` は `:206` と `syncPlaybackState` (`:562`、呼ぶのは `:621`・`:725`・`:730`)。
  - 源の初期化の effect (`:192-209`) は、props の変化で state を書く。
- **音量と速さを要素に 2 回書く。**
  - 音量: `applyVolume` が両方の要素に書く (`:549-551`)。effect (`:664-670`) が `activeSource`・`fileUuid`・`isOriginalSourceRequested`・`volume` の変化でもう一度書く。原寸への切り替えは、プレビューの要素から読み直して書く (`:584`・`:596`)。
  - 速さ: `selectPlaybackRate` が書く (`:500-502`)。effect (`:672-678`) がもう一度書く。長押し (`:343`・`:359-362`) と切り替え (`:586`・`:595`) も書く。`playbackRate` は effect で ref に写す (`:654-656`)。
- **ファイルが変わったときの effect は、今の呼び手では最初の 1 回だけ走る (0.1)。**
  - `:643-652` (ジェスチャ・倍速の表示・飛ばしの表示・速さのメニューを戻す)、`:660-662` (キーを受ける)、`:631-633`・`:664-670`・`:672-678` の `fileUuid`。
  - コメント (`:658-659`) は「次のファイルに差し替えても」と書く。差し替えのときは作り直される。
- 細い幅の判定 (`isNarrowLayout`) は、自分の `ResizeObserver` で測る (`:786-812`)。同じ目的の `useElementWidth` (`Common/useElementWidth.ts:10`) があり、`EcadPreview` はそれを使う (`EcadPreview.tsx:73`)。自分で測る方は、layout effect で最初に 1 回測る。

### 相手のいない配線

- `onPlayStateChange`・`onVolumeChange`・`initialVolume` (`:28-30`) を渡す呼び手は無い。コメント (`:27`) は「サイドバーと合わせるため」と書く。`onPlayStateChange` は ref に写して (`:141`・`:627-629`) 呼ぶ (`:563`)。
- `deferOriginalLoad` は、オーバーレイが常に false を渡し (`FullPreviewOverlay.tsx:387`)、ほかの呼び手は渡さない。`resolveUrl` の空を返す枝 (`:171`) には届かない。

### 親子の往復

- 原寸の読み込みは、画像と同じ往復である。
  - プレビューが読めないと `onLoadOriginal` を呼ぶ (`:555-559`)。オーバーレイが `loadOriginalRequested` を返す。
  - 原寸の要素が再生できるようになると切り替える (`:904-908`)。失敗は `onOriginalLoadError` (`:604`・`:909-913`)。
- 「原寸を読む」のメニューの表示は、2 か所が同じ旗を見る。オーバーレイ (`isPreview` = `showPreviewSourceMenu`、`previewMediaSources.ts` の `originalRequested` で隠す) と、この部品 (`:872` の `!loadOriginalRequested`) である。

### 今のままでよいもの

- ジェスチャ (長押しの倍速・ダブルタップ) の途中の状態は `gestureRef` 1 つにある (`:145`)。
- 速さと音量のメニューの開閉と、文字起こしの欄は、その場の state で、書く所が決まっている。外を押して閉じる effect が 2 つ同じ形である (`:680-711`)。
- 外からの移動の要求 (`:748-784`) は、要求の id を ref に置き、1 回だけ動かす。

### 分けるべきか

持ち主の問題がある。今の要素 (3 つの写し)、要素の値の写し (書く所 8)、音量と速さの 2 重の書き込みは、どれも「どの要素が今の要素か」に持ち主が 1 つ無いことから来る。ジェスチャとメニューは持ち主が決まっている。

---

## 4. `Dashboard.tsx`

作業ツリーでは、別のセッションが手書きの型を生成された型 (`types/api.generated`) に置き換えている途中である。state の形は変わっていない。

### 持ち主

- **バックエンドが生きているか (`serviceStatus.rust`・`rustError`) を、2 つの源が書く。**
  - タスクの SSE: 届くと true にして誤りを消す (`:318`)。切れると false と `'SSE Disconnected'` (`:325`)。管理者だけ (`:308`)。
  - 15 秒ごとの `/system/stats`: 成功で true にして誤りを消す (`:360`)。失敗で false にする (`:363`、誤りの文字は前のまま)。
  - 表示は最後に書いた方で決まる。SSE が切れたままでも、次の stats の成功で「オンライン」になり、誤りの文字も消える。
  - 読む所は上の 4 つの数字 (`:406`) と、サービスの図の根 (`:549-551`) である。

### 親子の往復

- FUSE の測り直しは、子が親の値を書き換える往復である。
  - `FusePerformancePanel` が測った値を `onMeasured` で上げる (`FusePerformancePanel.tsx:44`)。親は `systemStats.storage.fuse_performance` を書き換え (`:246-248`)、`measure` として返す (`:794`)。
  - 次の 15 秒の読み込みは `systemStats` を丸ごと置き換える (`:359`)。サーバーの `/system/stats` も最後の測定を返す (`FusePerformancePanel.tsx:8-9`) ので、写しは食い違わない。

### 今のままでよいもの

- 公開ページ (`:250-268`)・共有 (`:270-288`)・キュー (`:292-327`)・状態の読み込み (`:330-403`) は、それぞれ 1 つの effect が 1 つの state の組を持つ。公開ページと共有は、一覧・読み込み中・誤りの 3 つの組を同じ形で 2 回書く。
- キューの最初の状態 (`:296-297`) と SSE (`:316`) は同じ state を書く。同じ形のデータで、SSE の 2 秒の遅れを埋めるためである (コメント `:290-291`)。
- 削除の確認 (`publishToDelete`・`shareToDelete`) は、確認のあと手元の一覧から外す (`:1239`・`:1253`)。30 秒ごとの読み込みとも食い違わない。
- 描画の大半 (サービスの図・プール・キュー・ページ・共有) は、state を持たない派生値である。

### 分けるべきか

持ち主の問題は 1 か所 (生死の旗に書き手が 2 つ) である。ファイルを分けても、この旗の書き手は変わらない。持ち主の観点からは、分ける理由が無い。

---

## 5. `GeoMapPreview.tsx`

前半の約 650 行 (`:81-728`) は、GPX・KML・GeoJSON・TopoJSON・Shapefile・FIT を読む純関数で、state を持たない。部品は `:730` からである。

### 持ち主

- **「全体を収める視点」を 3 か所が決める。**
  - `effectiveView` (`:879-887`): `view` が null なら、描画の中で収める視点を計算する。
  - 自動で収める effect (`:889-907`): 同じ計算の結果を `view` に書く。描画が既に出している派生値を state に写す effect である。最初の表示では、同じ視点で 2 回描く。
  - `fitToData` (`:994-998`): 押されたら、収める視点を `view` に書く。
  - 手で動かしたか (`manualViewRef` `:753`) と、最後に収めた鍵 (`autoFitKeyRef` `:754`) の 2 つの ref が、effect が手の視点を上書きしないように守る。`manualViewRef` を書くのは `zoomBy` (`:917`)、`panBy` (`:960`)、`fitToData` (`:996`)、読み込み (`:777-778`) である。
- **生のテキストを 2 つ持つ。**
  - `rawText` の state (`:746`) と `documentData.rawText` (`:52`)。テキストの源では、両方に同じ文字列が入る (`:824`・`:830`)。
  - `documentData.rawText` を読むのは、バイナリの源で `rawText` に写す所 (`:803`) だけである。
  - `rawText` を先に入れるのは、読めなかったときも Raw の欄に出すためである (`:824`)。
- **大きさを 2 つの所から読む。** `containerSize` は `ResizeObserver` で測る (`:855-877`)。描画は、それが 0 のときに DOM の `clientWidth` を読む (`:881-882`・`:1093-1094`)。
- `viewportRef` (`:752`) は書く (`:851`) だけで、読む所が無い。要素は `viewportNode` の state で持つ (`:751`・`:850-853`)。
- 読み込みの effect は、最初に 7 つの state と 2 つの ref を戻す (`:771-779`。表示の切り替え `viewMode` も `'map'` に戻す)。今の呼び手では最初の 1 回にだけ走る (0.1)。

### 今のままでよいもの

- 読み込み (`:767-848`) は 1 つの effect で、取り消しの旗を持つ。
- ジェスチャは `canvasGestures` に 1 回つなぎ (`:985-988`)、`useEffectEvent` で最新の視点を読む (`:972-984`)。視点の更新は `setView` の更新関数で前の値から作る (`:918`・`:961`)。
- 解析の純関数は state を持たない。

### 分けるべきか

持ち主の問題は地図の視点 1 つにある。収める視点を描画・effect・ボタンの 3 か所が決め、2 つの ref で守る。解析の純関数 (約 650 行) は持ち主の問題を持たない。持ち主の観点で分ける理由があるのは、視点のまとまりだけである。

---

## 6. `EcadPreview.tsx`

描画は `useCanvasViewport` の `draw` が `drawRef` (`:110`) を読んで行う (`:116-130`)。`drawRef` は「いま何をどう描くか」を持つ: 種類・文書・表示の設定・強調するネット・選択の箱・ユニット。

### 持ち主

- **`drawRef` は state の手書きの写しである。** 中身の `pcbOpt`・`schOpt`・`hlNet`・`sel.bb`・`libSel`・`libUnit`・`pcb`/`sch` は、どれも state にもある。
  - `drawRef` を丸ごと書く所が 13 ある。
    - 読み込み (`:156`・`:179`・`:187`・`:204`・`:228`・`:234`・`:246`)
    - `openSheet` (`:346`)・`showEagleSheet` (`:363`)・`showPackage` (`:373`)・`selectSymbol` (`:400`)・`showFootprint` (`:423`)・`showBoard` (`:435`)
    - どの関数も、state (`setSch`・`setLibSel` など) と `drawRef` を両方書く。
  - 中身を書き換える effect が 2 つある。`:380-387` は設定・ネット・選択を写す。`:405-411` はユニットを写して収め直す。
- **種にする設定が 3 通りある。**
  - 基板と回路図の読み込みは既定値 (`:179`・`:187`・`:228`・`:234`)。
  - 部品の表示と基板に戻るときは `pcbOpt` (`:204`・`:246`・`:373`・`:400`・`:423`・`:435`)。
  - シートの切り替えは `schOpt` (`:346`・`:363`)。
  - 読み込みの effect は `pcbOpt` を依存に入れない (eslint-disable `:263-265`)。`pcbOpt` と `schOpt` は読み込みの初めに戻さない (`:146-152`)。
  - 今の呼び手では部品ごと作り直される (0.1) ので、既定値と state は同じである。作り直されずにファイルが変われば、チェックボックスと描画が食い違う形である (推測)。
- **「いま何を見せているか」を 3 つで表す。**
  - `kind` と `pcb`・`sch`・`libSel` の組。`libSel` があれば、基板でも部品を見せる (`:444`・`:495`・`:526`)。
  - `drawRef.t`。
  - EAGLE のシートは、番号 (`sheetIdx` `:91`) と `sch` の 2 つで持つ (`:360-361`)。
- **未解決の記号 (`missing`・`clipped`) を、可変の文書から state に写す所が 2 つある。**
  - 描画が `sch.missing` を埋める (コメント `:389`)。
  - effect (`:390-394`) と、ライブラリを読んだ後 (`:317-321`) が、1 フレーム後に state へ写す。後者は state の中の文書を直接書き換える (`:318` の `sch.missing.clear()`)。
- **レイヤの表示は ref が正で、数を数える state で描き直す。** `visRef` (`:109`) と `layerVer` (`:103`・`:484-490`)。パネルは描画中に ref を読む (`:660`)。理由はコメント (`:106-107`) にある。
- `onCanvasClick` を effect で `clickRef` に写す (`:474`)。`useCanvasViewport` の `onClick` が ref を通して呼ぶ (`:125`)。
- **`useCanvasViewport` の ref を外から書く。**
  - `fit` の前に `viewRef.current.touched = false` を 14 か所で書く (`:180`・`:188`・`:205`・`:229`・`:235`・`:247`・`:347`・`:364`・`:374`・`:401`・`:409`・`:424`・`:436`・`:477`)。
  - `fit` は自分で `touched` を false にする (`useCanvasViewport.ts:79`)。箱が不正なときは、その前に戻る (`:78`)。
  - 同じ書き方が `XschemPreview`・`VcdPreview`・`FitsPreview`・`VensimPreview`・`IcLayoutPreview` にもある。
- 座標の表示 (`status`) は `onViewChange` で書く (`:126-129`)。`onViewChange` は、描くたびとポインタが動くたびに呼ばれる (`useCanvasViewport.ts:63`・`:175`)。ポインタが動くたびに、部品全体を描き直す。
- `selectSymbol` はユニットを 1 にして収める (`:399-402`)。ユニットが 1 でなかったときは、ユニットの effect (`:405-411`) がもう一度収める。

### 今のままでよいもの

- 横の一覧 (`nets`・`footprints`・`symbolList`・`schComps`・`badges`・`layers`) は `useMemo` の派生値である (`:494-546`)。
- 兄弟のファイルの一覧 (`:276-292`) は、ref に 1 回だけ置く。
- 幅とパネルの開閉は、共有のフック (`useElementWidth`・`usePanelOpen`、`:73-75`) を使う。

### 分けるべきか

持ち主の問題がある。描画の荷は state 6 つの写しで、書く所が 13 と写す effect が 2 つあり、種の値が 3 通りある。「いま何を見せているか」が 3 つの形で持たれる。横の一覧と、描画の外の部分 (ネットリストの表・プロジェクトの情報) は、持ち主が決まっている。

---

## 7. `SharedView.tsx`

別のセッションが段 C1 の書き換えをしている (作業ツリー、コミット前)。下はディスクにある形である。

- **C1 で済むもの。**
  - 行の id は、パスの文字列をやめた。パスごとに番号を振り、ページの間持つ (`rowIdByPathRef` `:166-176`、`toSharedInode` `:59-85`)。
  - 並べ替え・検索・表示の切り替え・隠しファイルは、`useExplorerView` と `useShowHidden` に載った (`:582-584`)。
  - 前の調査 ([frontend-structure-followups-2026-10-15.md](../done/frontend-structure-followups-2026-10-15.md) の 4) の、id と並べ替えと隠しファイルの話は、この書き換えで済む。
- アップロードは前と同じ、1 ファイルずつの multipart である (`:348-371`、段 C2)。

### 持ち主

- **開いているフォルダを 3 つで持つ。** `currentPath` (`:149`)、`currentDirectoryUuid` (`:150`)、パスから uuid への ref (`directoryUuidByPathRef` `:165`)。
  - `setCurrentDirectory` (`:193-198`) が 3 つを書く。`currentPath` を書くのは、この関数だけである。
  - effect (`:211-216`) は、`currentPath` が変わると、ref から `currentDirectoryUuid` を書き直す。`setCurrentDirectory` が同じ値を既に書いているので、この effect は値を変えない。
  - 戻るとパンくず (`:861-869`) は、ref から uuid を引いて `setCurrentDirectory` に渡す。
- **一覧 (`contents`) は、どのフォルダの物かを持たない。**
  - 読むのは effect (`:222-226`) と `refreshCurrentDirectory` (`:342-346`) である。`fetchContents` (`:259-280`) に、古い答えを捨てる仕組みは無い。速く移ると、前のフォルダの答えが後から届いて一覧を上書きしうる (推測。動かしてはいない)。
  - フォルダを移ってから答えが届くまで、前のフォルダの行を、新しいパスで行にする (`pathOf` `:578`、`mapToInode` `:579`)。行の番号もそのパスで振られる。
- **パスワードが要るか (`needsPassword`) を書く所が 3 つある。** `fetchInfo` (`:247-251`)、`fetchContents` (`:268` で false、`:274` で 401 なら true)、`handleVerify` (`:288`)。
  - 鍵の cookie が切れて 401 になると、パスワードを入れ直す画面になる (PA-288)。入れ直すと、`handleVerify` が `fetchInfo` を呼ぶ。`fetchInfo` は開いているフォルダを根に戻す (`:246`)。下のフォルダにいた訪問者は、根に戻る。
  - その間、`needsPassword` が false になった時点で、effect が前のフォルダを一度読む (`:222-226`)。そのあと根を読む。上の古い答えの話と重なる (推測)。
- **選択を消す所が 2 つある。** フォルダを開くとき (`:590`) と、`currentPath` が変わったときの effect (`:228-231`)。effect は、新しいフォルダを作る欄も閉じる。
- **ダイアログは、開いているかと対象の 2 つの state で持つ。**
  - 名前の変更: `renameModalOpen` (`:154`)・`renameTarget` (`:155`)。書く所は `:407-408`・`:1033-1034`。
  - 削除: `deleteConfirmOpen` (`:158`)・`itemsToDelete` (`:159`)。書く所は `:438-439`・`:445`・`:461`・`:1023-1024`。
  - エクスプローラは段 B2 で、同じダイアログを `useExplorerDialog` の共用体にした ([prs/explorer-dialogs-2026-10-18.md](../../prs/explorer-dialogs-2026-10-18.md))。
- **開いているページ (`activePage`) を、state とページの帯の横のスクロール位置の 2 つで持つ。**
  - タブを押すと、`navigateToPage` が state を書き、なめらかにスクロールする (`:527-534`)。
  - スクロールの受け手 (`:503-509`) は、スクロールの位置から計算したページを state に書く。なめらかなスクロールの途中では、途中のページの番号を書き戻す。タブの強調が行き来する形である (推測。動かしてはいない)。
  - この effect は、`activePage` が変わるたびにつなぎ直す (`:525`)。ページの数が減ったときは、別の effect が state を直す (`:493-497`)。
- `token` は URL から読み、マウントの effect で state に入れる (`:200-209`)。最初の描画では空である。

### 今のままでよいもの

- 選択と並べ替えと検索は、エクスプローラと同じフック (`useFileNavigatorSelection` `:623-638`、`useExplorerView` `:584`) を使う。
- プレビューの前後 (`:600-621`) は、並べた一覧からの派生値である。
- ドラッグの深さは、ref 1 つにある (`:178`)。

### 分けるべきか

持ち主の問題がある。開いているフォルダ (3 つの写しと、値を変えない effect)、一覧とフォルダの対応、パスワードの旗 (書く所 3)、ダイアログの組、ページの番号 (state とスクロール位置) である。C1 の書き換えは並べ替えと id を済ませるが、これらには触れない。
