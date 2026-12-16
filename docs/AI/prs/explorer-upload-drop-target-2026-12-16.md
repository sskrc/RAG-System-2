# エクスプローラーへのドロップの行き先 (2026-12-16)

利用者の報告 (2026-12-16): ドラッグアンドドロップのアップロードが、開いているフォルダでなく中のフォルダに入ることがある。
フォルダの行が横幅いっぱい受け口になっているため。

調査は [explorer-upload-drop-target-2026-12-16.md](../research/done/explorer-upload-drop-target-2026-12-16.md)、
方針は [explorer-upload-drop-target-2026-12-16.md](../plan/done/explorer-upload-drop-target-2026-12-16.md)。

## 変えたこと

- **受け口を名前だけに** (`utils/useFolderDropTargets.ts`): OS のファイルは、イベントの target が印
  `data-upload-drop-zone` (`UPLOAD_DROP_ZONE_ATTR`) の中にあるときだけフォルダが受ける。`dragover` と `drop` が同じ
  判定を使う。受け口から出て行のほかの所へ来たら、枠と行き先を消す。印の外の `drop` は伝播を止めず、ページの受け口
  (開いているフォルダ) へ流れる。
- **一覧の行** (`Components/FileList.tsx`・`FileList.module.css`): アイコンと名前を `<span class={uploadDropZone}>` で包み、
  印を付けた。`flex: 0 1 auto` で文字の幅だけになり、長い名前は列の幅で切れる (省略記号は今までどおり)。
- **格子のタイル** (`Components/FileGrid.tsx`): タイル全体に印。
- **スプリングロードは行の移動だけ**: OS のファイルがフォルダの上で止まっても、フォルダは開かない。
- **案内の名前** (`utils/useExplorerUpload.ts`・`FileExplorer.tsx`・`UploadDropOverlay.module.css`): hook が行き先の
  フォルダを `onUploadTargetChange` で知らせ、`useExplorerUpload` の `uploadTarget` に持つ。案内は
  「<行き先> にドロップしてアップロード」と、フォルダの名前の上ではそのフォルダ、ほかでは開いているフォルダを言う。
  重ねの `backdrop-filter: blur(4px)` を外し、行の破線の枠が透けて見えるようにした。
- **口が無い画面**: `onUploadToFolder` を渡さない `FileList`・`FileGrid` (共有のページ・会話のファイル) では、フォルダは
  OS のファイルで枠を出さず、`preventDefault` もしない。

変えていないもの: 内部の行の移動 (行全体がフォルダの受け口・止まると開く)・パンくず。

## 試験

- `utils/__tests__/osFileDropTarget.test.tsx` (7): 一覧では名前の上で落とすとフォルダへ・行き先を知らせる・伝播を止める。
  サイズの列で落とすとフォルダは受けず、ページへ伝わる。名前から行のほかへ移ると行き先が消える。2 秒止まっても
  開かない。口が無ければ受けない。行の移動は行のどこからでもフォルダへ入り、止まると開く。格子はタイルのどこでも
  フォルダへ。直す前の hook で流すと 5 件が落ちた。
- `FileExplorer/utils/__tests__/` 全 19 ファイル 149 件 (新しい試験を含む) が通った。画面の vitest 全体は 4061 件が通り、落ちた 3 件は
  今回触っていない所: `cssModules.test.ts` の 2 件 (`FileExplorer.module.css:29`・`:46`、`PhotoFilterBar.module.css:51`) と、
  負荷で 5 秒を超えた `breakpoints.test.ts` (単独では通る)。
- `tsc` の誤りは今回触っていない 2 件 (`chat/useChatComposer.ts`・`Photos/__tests__/photoLiveSync.test.tsx`)。
  eslint は触ったファイルで誤り 0 (警告は前からある `any`)。

## 残り

- 実物のブラウザでの手触り: user-actions の U79。
