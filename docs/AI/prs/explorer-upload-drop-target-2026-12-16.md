# エクスプローラーへのドロップの行き先 (2026-12-16)

利用者の報告 (2026-12-16): ドラッグアンドドロップのアップロードが、開いているフォルダでなく中のフォルダに入ることがある。
フォルダの行が横幅いっぱい受け口になっているため。

調査は [explorer-upload-drop-target-2026-12-16.md](../research/done/explorer-upload-drop-target-2026-12-16.md)、
方針は [explorer-upload-drop-target-2026-12-16.md](../plan/done/explorer-upload-drop-target-2026-12-16.md)。

## 変えたこと

- **受け口を名前だけに** (`utils/useFolderDropTargets.ts`): OS のファイルは、イベントの target が印
  `data-upload-drop-zone` (`UPLOAD_DROP_ZONE_ATTR`) の中にあるときだけフォルダが受ける。`dragover` と `drop` が同じ
  判定を使う。受け口から出て行のほかの所へ来たら、枠と行き先を消す。印の外の `drop` は伝播を止めず、ページの受け口
  (開いているフォルダ) へ流れる。行の子の間 (アイコンから名前へ) の移動で行に届く `dragleave` は、`relatedTarget` がまだ
  行の中なら無視する (案内の名前が途中で開いているフォルダに戻ってちらつかないように。行の移動のスプリングロードも
  子の間で数え直さなくなった)。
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

- `utils/__tests__/osFileDropTarget.test.tsx` (8): 一覧では名前の上で落とすとフォルダへ・行き先を知らせる・伝播を止める。
  アイコンから名前へ移っても行き先が消えない。
  サイズの列で落とすとフォルダは受けず、ページへ伝わる。名前から行のほかへ移ると行き先が消える。2 秒止まっても
  開かない。口が無ければ受けない。行の移動は行のどこからでもフォルダへ入り、止まると開く。格子はタイルのどこでも
  フォルダへ。直す前の hook で流すと 5 件が落ちた (アイコンから名前の試験は後から足した)。
- `components/FileExplorer/` の試験は全 214 ファイル 2231 件が通った。画面の vitest 全体は 4061 件が通り、落ちた 3 件は
  今回触っていない所: `cssModules.test.ts` の 2 件 (`FileExplorer.module.css:29`・`:46`、`PhotoFilterBar.module.css:51`) と、
  負荷で 5 秒を超えた `breakpoints.test.ts` (単独では通る)。
- `tsc` の誤りは今回触っていない 2 件 (`chat/useChatComposer.ts`・`Photos/__tests__/photoLiveSync.test.tsx`)。
  eslint は触ったファイルで誤り 0 (警告は前からある `any`)。

## 残り

- 実物のブラウザでの手触りと、受け口が文字の幅に収まっているか (jsdom は配置を持たないので、試験では確かめていない):
  user-actions の U79。dev の画面はまだこの版ではない。
- パンくずの扱いは利用者が決めた (U80)。下の「パンくず」で直した。

## パンくず (同じ日の 2 つ目の修正)

パンくずの項目は OS のファイルでも枠を出し、止まるとそのフォルダへ移動したが、止まらずに落とすと開いているフォルダに
入っていた。利用者の判断 (2026-12-16「おすすめの方法で修正して」、user-actions の U80) で、一覧のフォルダの名前と
同じ扱いにした。

- `Components/Breadcrumbs.tsx`: OS のファイルを項目に落とすと、そのフォルダへアップロードする (`onUploadToFolder`、
  伝播を止める)。案内の名前もその項目になる (`onUploadTargetChange`)。OS のファイルでは止まっても移動しない。
  口が無い画面 (共有のページ・会話のファイル) では、OS のファイルに枠を出さず、`preventDefault` もせず、ページの
  受け口へ任せる。行の移動は今までどおり (項目のフォルダへ移す・止まると開く)。子の間の `dragleave` は無視する。
- `Components/ExplorerToolbar.tsx`: 2 つの口をパンくずへ渡す。`FileExplorer.tsx` が `uploads.uploadToFolder` と
  `uploads.setUploadTarget` を渡す。
- `utils/useExplorerUpload.ts`: 行き先の型を `Inode` から `{ id, name }` にした (パンくずの項目は inode でない)。

試験: `osFileDropTarget.test.tsx` に 4 件 (項目に落とすとそのフォルダへ・止まっても開かない・口が無ければ受けない・
行の移動は今までどおり)。直す前の `Breadcrumbs` では OS のファイルの 3 件が落ちる。`components/FileExplorer/` の試験は
全 214 ファイル 2235 件が通った。`tsc` の誤りは前と同じ 2 件 (触っていないファイル)、eslint は誤り 0。

## パンくずで止まると移動するのを戻した (同じ日の 3 つ目の修正)

利用者 (2026-12-16): 「パンくずに移動するのは良いと思うのでそれは元に戻して」。`Breadcrumbs` は OS のファイルでも、
項目の上で 0.6 秒止まるとそのフォルダへ移動する (アップロードの口がある画面で)。落とせばその項目のフォルダへ入るのは
そのまま。一覧のフォルダの行は、OS のファイルでは止まっても開かないまま。試験は「止まっても開かない」を
「止まると開く (0.3 秒では開かない)」に替えた。`components/FileExplorer/` の試験は全 2235 件が通った。
