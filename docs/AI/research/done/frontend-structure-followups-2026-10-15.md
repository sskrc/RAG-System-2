# フロントエンドの構造: 分割のあとに残ったもの (2026-10-15)

巨大コンポーネントの分割 ([prs/giant-components-split-2026-10-15.md](../../prs/giant-components-split-2026-10-15.md)) を終えたあとに残った事実をまとめる。分ける途中で読んで気づいたものと、28 の対象の外のものである。直し方は [frontend-structure-followups-2026-10-15.md](../../plan/done/frontend-structure-followups-2026-10-15.md) に書いた。

設計の監査 ([architecture-review-2026-10-10.md](../open/architecture-review-2026-10-10.md)) に載っている話は、ここでは ID で指すだけにして、本文はそちらに置く。行の番号は 2026-10-15 の 59c15040 のものである。

---

## 1. 28 の対象の外の大きいファイル

`src` の `.ts`・`.tsx` のうち 1,000 行を超えるもの (テストとベンダリング物を除く)。分割した 5 つは、どれもこの表から外れた。

| ファイル | 行数 | useState | useRef | effect |
| --- | --- | --- | --- | --- |
| `FileExplorer/Viewers/Audio/MidiDAWPlayer.tsx` | 1,896 | 16 | 35 | 10 |
| `Dashboard/Dashboard.tsx` | 1,710 | 16 | 1 | 4 |
| `FileExplorer/Viewers/Specialized/GeoMapPreview.tsx` | 1,501 | 9 | 4 | 4 |
| `FileExplorer/ZoomablePreviewImage.tsx` | 1,403 | 14 | 16 | 16 |
| `FileExplorer/MediaInfoSheet.tsx` | 1,356 | 12 | 1 | 3 |
| `FileExplorer/Viewers/Specialized/EcadPreview.tsx` | 1,202 | 25 | 6 | 6 |
| `FileExplorer/Viewers/Specialized/SequencePreview.tsx` | 1,188 | 19 | 8 | 4 |
| `Config/UnifiedConfigForm.tsx` | 1,180 | 3 | 2 | 1 |
| `FileExplorer/Viewers/Video/VideoPlayer.tsx` | 1,145 | 15 | 17 | 15 |
| `FileExplorer/Viewers/Specialized/ic/eagleXml.ts` | 1,144 | 0 | 0 | 0 |
| `pages/SharedView.tsx` | 1,093 | 27 | 6 | 9 |
| `FileExplorer/Viewers/Audio/VocaloidPreview.tsx` | 1,042 | 12 | 24 | 5 |
| `FileExplorer/Viewers/Specialized/ThreeDPreview.tsx` | 1,023 | 6 | 10 | 1 |
| `FileExplorer/Viewers/Audio/AudioAnalysisPlayer.tsx` | 1,009 | 17 | 17 | 7 |
| `FileExplorer/Viewers/Registry.tsx` | 1,002 | 0 | 0 | 0 |

- 中身は読んでいない。数えたのは行と、`useState[<(]`・`useRef[<(]`・`useEffect(` の呼び出しだけである。
- `Dashboard.tsx` の `showLegacyBenchmarks = false` (889) が隠す約 250 行は描かれない (AR-115)。
- `eagleXml.ts` と `Registry.tsx` は状態を持たない。前者は形式の変換、後者は 66 行の登録表である。行数だけで同じ扱いはできない。

## 2. エクスプローラ: 一覧を書く所が 3 つある

- 一覧の状態 (`files`・`loading`) は `FileExplorer.tsx` にある。書くのは次の 3 つである。
  - `FileExplorer.tsx` の state そのもの
  - `useFileOperations` (`hooks/useFileOperations.ts`): 読み込み・作成・削除。`setFiles`・`setLoading`・`setSelectedFiles` を引数で受ける (`FileExplorer.tsx:151-157`)
  - `useLiveInodeSync`: SSE の出来事で行を足す・消す・差し替える
- `useFileOperations` は届いた一覧を自分で並べる (`sortInodes`、`useFileOperations.ts:11-14`、`localeCompare`)。画面は `sortExplorerFiles` でもう一度並べる。2 つの比べ方は違う (`localeCompare` と、小文字にした文字列の `<`)。画面に出る順は後の方で決まる。
- 一覧の読み込みの SSE (`useFileOperations.ts:76-143`) は、`end` が来る前に切れたとき、受け取った分が 1 件以上あれば、それを一覧として出して終わる (`:125-131`、静かな再読込でないとき)。JSON で全件を取り直すのは、1 件も受け取っていないときだけである。途中で切れた大きなフォルダは、欠けたまま表示されうる (推測。動かしてはいない)。

## 3. エクスプローラ: ダイアログの持ち主が 3 つある

- 名前の変更・共有・ACL・変換・高解像度化・UtaFormatix は `useExplorerDialog` の共用体である。
- 削除の確認・移動・操作の名前の衝突は `useFileOperations` の state である。
- アップロードの名前の衝突は `FileUploadProvider` の state で、`ConflictModal` が操作の衝突と 1 つの部品で出す。
- キーボードを持つ `modal` スコープを有効にする条件は、名前の変更・削除の確認・移動の 3 つだけである (`FileExplorer.tsx:165-168`)。ほかのダイアログは、それぞれの部品の作りに任されている (AR-92)。

## 4. 共有フォルダ

- 共有の行の `Inode.id` は、パス (または名前) の文字列を `as any` で数値の型に入れている (`SharedView.tsx:58-63`)。選択の状態機械は id を `===` で比べるだけなので動く。型は実際の値と合っていない。
- 並べ替えは、キーで並べたあとにフォルダを先頭へ寄せる 2 回のソートのままである (`SharedView.tsx:589-615`)。隠しファイルは絞り込まない (AR-84)。エクスプローラの `sortExplorerFiles` (`FileExplorer/utils/useExplorerView.ts`) は export されていて、ほかの部品からも呼べる。
- アップロードは 1 回の multipart の送信で、`FileUploadProvider` の分割・進捗・取り消しを使わない (AR-84)。共有の送り先は公開の経路 (`shares/:token/...`) で、所有者の `fs/upload` とは別である。分割の送信に当たる公開の経路があるかは調べていない。

## 5. SSE

- 要約の進みの SSE (`useSidebarFileDetails.ts:436`) は `onerror` を持たない。HTTP エラーで切れると、ブラウザは再接続しない。状態は「インデックス中」のまま、ファイルを選び直すまで変わらない (推測)。
- 高解像度化のジョブは、ジョブごとの SSE (`ImageUpscaleProvider.tsx:134-187`) と、1 秒ごとのポーリング (`:121-129`) の 2 つで同じ状態を読む。SSE が切れても、ポーリングが進みを拾う。
- 300 ms で出来事をまとめる処理が、`useFsWatcher.ts:71` と `usePhotoEventStream.ts:49` に別々にある (AR-91)。

## 6. 確かめる仕組み

- 部品全体を描くテストは無い。`FileExplorer`・`AIChat`・`PhotoExplorer`・`PeopleWorkspace`・`FullPreviewOverlay`・`SharedView` を描くテストは 0 件である。テストは純関数とフックと番人である。
- 分割の確認に使った操作の台本 (`run-x-explorer.mjs` など 4 本、計 38 件) と画面の比較の道具は、セッションの一時ディレクトリにあり、リポジトリに入っていない。npm の依存は無く、Node 22 の組み込みの WebSocket と、システムの `google-chrome` だけで動く。
- `apps/frontend-web/package.json` の試験は `vitest` だけで、ブラウザで動かす試験 (E2E) の仕組みは無い。

## 7. 設計の監査に残っているもの

本文は [architecture-review-2026-10-10.md](../open/architecture-review-2026-10-10.md) にある。

- AR-81: プレビューでできること (テキストの保存など) が、開いた呼び手の渡す props で決まる。
- AR-84: 共有フォルダの一覧の操作 (並べ替え・アップロード・新規フォルダ・名前の変更・削除) が別の実装。
- AR-90: 顔と人物の API を、プレビュー (`usePreviewFaceActions`) と写真の画面 (`PersonDetailView`・`PeopleWorkspace`) が別々に呼ぶ。
- AR-91: 上の 5 の SSE。
- AR-92: キーボードのディスパッチャが写真とチャットの系統を覆わない。モーダルがキーボードを持つ仕組みが 4 通りある。
- AR-115: 登録表の届かない `'video-native'` の行、オーバーレイが読まない `setForceEmulatorActive`、閉じると捨てる MIDI の位置の往復、使われない `compact` の分岐 (38 ファイル)、`Dashboard.tsx` の約 250 行。

## 8. 実機で見ていないもの

分割の修正のうち、dev で見られなかったものは [device-verification-pending-2026-10-13.md](../open/device-verification-pending-2026-10-13.md) に足した。
