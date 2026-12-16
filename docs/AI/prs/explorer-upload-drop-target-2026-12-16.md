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

## `<main>` の余白も受け口に (同じ日の 4 つ目の修正)

利用者 (2026-12-16): 「いまは <div> を対象にしているけど、<main> の中を全て取れば、端の方はそもそもリストがないから
カレント Dir に入れられるのでは?」。受け口はエクスプローラーの `<div>` で、殻の `<main>` の余白 (広い画面で四方 24px)
の帯はどこも受けていなかった (調査の 4)。

- `index.css`: `.app-main` の余白を変数 `--app-main-padding` に持ち、狭い画面の 2 つの規則は変数だけを替える。
  `[data-fills-main]` を直下に持つ `<main>` は余白を 0 にし (`.app-main:has(> [data-fills-main])`)、その子が同じ
  余白を内側に持つ。
- `FileExplorer.tsx`: いちばん外の `<div>` (受け口) に `data-fills-main`。受け口と案内の重ね (`inset: 0`) が
  `<main>` の端まで広がり、中身の位置は変わらない。

確かめ (実物の Chromium、`e2e/build.sh` で HEAD と作業ツリーをビルドし、`e2e/lib.mjs` の模擬の API で開いた探り):

| 幅 | `<main>` の余白 | 中身 (道具の帯の下・表) の位置と大きさ | `<main>` の左端から 4px でのドラッグ |
| --- | --- | --- | --- |
| 1440 | 24px → 0 (エクスプローラーが 24px を持つ) | 前後で同じ (表 308,119 1108×770) | 前: 受け手 `MAIN`・受けず・案内なし → 後: エクスプローラーが受け、案内が出る |
| 1000 | 16px → 0 | 前後で同じ (表 16,142 968×655) | 同じく、前は受けず → 後は受ける |
| 390 (指) | 上下 8px → 0 | 前後で同じ (表 0,112 390×724) | 左右に余白は無く、前後とも受ける (上下の 8px は後で受け口になった) |

試験: `src/__tests__/style` と `components/FileExplorer` の vitest は 2358 件が通り、落ちた 4 件のうち 2 件は前からの
`cssModules.test.ts`、2 件 (`cssLayers`・`breakpoints`) は負荷の時間切れで単独では通る。`e2e/screens.mjs` の
`explorer` の場面は、直す前のビルドでも一覧が出ず撮れなかった (台本と今の画面のずれ、今回とは別)。
