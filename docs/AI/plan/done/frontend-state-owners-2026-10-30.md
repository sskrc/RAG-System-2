# フロントの大きいファイル 7 つの、状態の持ち主を 1 つにする (2026-10-30)

元の調査: [frontend-large-files-2026-10-18.md](../../research/done/frontend-large-files-2026-10-18.md)。行の番号は 10-18 のもので、今はずれている。

どのファイルも、同じ値を書く所が複数ある・ref と state の 2 重・effect が描画の派生値を state に写す、のどれかがある。
直し方の決まりは全部に共通にする。

- 1 つの値には、書く所が 1 つの持ち主を置く。読み手は持ち主から読む。
- 描画で決められる値は state に写さない (派生値にする)。
- 「effect を作り直さずに最新の値を読む」は `useEffectEvent` にそろえる。React の外で回る輪 (rAF・音の予定) が読む値だけを ref に置く。
- 呼び手のいない props と、書くだけで読まない ref は消す。
- 見た目と挙動は変えない。変えるのは、調査が「推測」とした食い違い (古い答えが一覧を上書きする等) を直す所だけ。

## 方針

| 段 | ファイル | 持ち主にするもの |
| --- | --- | --- |
| S1 | `MidiDAWPlayer.tsx` | 再生の状態 (再生中か・時計・位置) を 1 つの持ち主 (再生の操作の集まり) にする。曲の終わりと停止は一時停止の手順を呼ぶ。`enabledTracks`・`keyHeight` の 2 重を 1 つに。`notesRef` を消す |
| S2 | `ZoomablePreviewImage.tsx` | 拡大と位置の持ち主を 1 つに (書く所 6 → 1)。表示する src と「読めた」を 1 か所で決める。true にならない `isSourceSwapping` を消す。回転と「収める」の effect の順を、1 つの手順にまとめる。ファイルごとの初期化を 1 つに |
| S3 | `VideoPlayer.tsx` | 今の要素の持ち主を 1 つに (3 つの写し → 1)。時間・長さ・再生中は要素のイベントから 1 か所で写す。音量と速さを要素に書くのを 1 か所に。呼び手のいない `onPlayStateChange`・`onVolumeChange`・`initialVolume` と届かない枝を消す。細い幅は `useElementWidth` |
| S4 | `Dashboard.tsx` | バックエンドが生きているかの書き手を 1 つにする (SSE と 15 秒の読み込みが互いに上書きしない) |
| S5 | `GeoMapPreview.tsx` | 「全体を収める視点」を、`view` が無いときの派生値の 1 つにする (自動で収める effect と 2 つの ref を消す)。読まない `viewportRef`、2 重の生のテキストを消す |
| S6 | `EcadPreview.tsx` | 描画の荷 (`drawRef`) を state から作る 1 か所にする (書く所 13・写す effect 2 → 1)。種にする設定を 1 通りに。「いま何を見せているか」を 1 つの型に。`useCanvasViewport` の `fit` の前の `touched = false` の手書き (Xschem・Vcd・Fits・IcLayout も) を消す。ポインタが動くたびに部品全体を描き直さない |
| S7 | `SharedView.tsx` | 開いているフォルダを 1 つの state に。一覧にどのフォルダの物かを持たせ、古い答えを捨てる。パスワードの旗の書き手を 1 つにし、入れ直しても今のフォルダに留まる。選択を消す所を 1 つに。ダイアログはエクスプローラの `useExplorerDialog` と同じ共用体に。開いているページの番号を 1 つの持ち主に。一覧の操作をエクスプローラと共有する話 (AR-84) は [architecture-review-leftovers-2026-10-30.md](../open/architecture-review-leftovers-2026-10-30.md) の同じ段で行う |

確かめ方: tsc・eslint・そのファイルの vitest。ビューアは e2e の画面の比較 (`screens.mjs`+`compare.mjs`) で、そのビューアの場面が前の版と差 0 (直した食い違いの分は差を説明する)。

## 進み具合

| 段 | 内容 | 状態 |
| --- | --- | --- |
| S1 | MidiDAWPlayer | ✅ tsc・eslint・vitest (Audio)・e2e の画面 5 場面 TOTAL 0 (PNG も同じ)・操作の台本 (拡大・再生/一時停止/停止・トラック・曲の終わり・BPM) が前後で同じ ([prs](../../prs/frontend-state-midi-player-2026-10-30.md)) |
| S2 | ZoomablePreviewImage | ✅ tsc・eslint・e2e の画面 4 場面 (差は揺れ 1 つ)・台本 preview 全部・回転の始めの倍率を前後で比較 ([prs](../../prs/frontend-state-zoomable-image-2026-10-30.md)) |
| S3 | VideoPlayer | ✅ tsc・eslint・vitest (Video 46 件)・e2e の画面 9 場面 TOTAL 0・台本 preview (player-keys・attached-sources)・速さ/音量/表示の前後比較 ([prs](../../prs/frontend-state-video-player-2026-10-30.md)) |
| S4 | Dashboard | ✅ tsc・eslint・台本 dashboard-backend-online (stats は答え SSE が切れる) は前の版で落ち直した版で通る ([prs](../../prs/frontend-state-dashboard-2026-10-30.md)) |
| S5 | GeoMapPreview | ✅ tsc・eslint・vitest (Specialized 694 件)・e2e の画面 3 場面 TOTAL 0 (PNG は取り込み失敗アイコンの揺れ)・操作の台本 (パン・ズーム・枠の大きさ変更・データに合わせる) の座標が前後で同じ ([prs](../../prs/frontend-state-geo-map-2026-10-30.md)) |
| S6 | EcadPreview (+ `useCanvasViewport` の `fit`) | ✅ tsc・eslint・vitest (Common 118+1 件)・e2e の画面 8 場面 TOTAL 0 (PNG は 1 枚が 6 バイト差)・操作の台本 (基板・回路図・EAGLE・記号) の canvas 指紋が前後で同じ ([prs](../../prs/frontend-state-ecad-preview-2026-10-30.md)) |
| S7 | SharedView | ✅ tsc・eslint・台本 shared-view-rules・shared-upload・shared-keyboard が前後で通る・新しい台本 shared-password-keeps-folder (入れ直しても今のフォルダ)・shared-stale-listing (古い答えを捨てる) は前の版で落ち直した版で通る・e2e の画面 9 場面 TOTAL 0 ([prs](../../prs/shared-view-state-and-ops-2026-10-30.md)) |
