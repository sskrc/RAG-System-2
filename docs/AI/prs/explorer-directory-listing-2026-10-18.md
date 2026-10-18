# エクスプローラの一覧の持ち主を useDirectoryListing の 1 つにした (段 B1、2026-10-18)

方針: [frontend-structure-followups-2026-10-15.md](../plan/open/frontend-structure-followups-2026-10-15.md) の段 B1。調査: [frontend-structure-followups-2026-10-15.md](../research/open/frontend-structure-followups-2026-10-15.md) の 2。

エクスプローラの一覧の状態 (`files`・`loading`) は `FileExplorer.tsx` にあり、書く所が 3 つあった。

- `FileExplorer.tsx` の state そのもの
- `useFileOperations`: 読み込み・作成・削除。`setFiles`・`setLoading` を引数で受けていた。
- `useLiveInodeSync`: SSE の出来事で行を足す・消す・差し替える。`setFiles` を受けていた。

`useFileOperations` は、届いた一覧を自分で並べていた (`sortInodes`、`localeCompare`)。画面は `sortExplorerFiles` でもう一度並べる (小文字にした文字列の比較)。

一覧の読み込みの SSE が `end` の前に切れたとき、受け取った分が 1 件以上あれば、それを一覧として出して終わっていた。JSON で全件を取り直すのは、1 件も受け取っていないときだけだった。途中で切れた大きなフォルダは、欠けたまま表示された。

## 変えたこと

- `components/FileExplorer/utils/useDirectoryListing.ts` を置いた。開いているフォルダの行を持ち、書くのはこのフックだけである。
  - 読み込み: `currentIno` が変わったら読む。`reload({ silent })` で読み直す。
    - 静かな読み直しは、画面の一覧を残し、全部が届いたときに 1 回で差し替える (前と同じ)。
    - 最初の読み込みは、届いた行をアニメーションのフレームごとに出す。
  - 行の編集: `upsert(inode)` (開いているフォルダにあれば差し替えるか足し、出て行ったら外す。フォルダにあるかを返す) と `remove(ino)`。
  - 行は、サーバーが送った順のまま持つ。画面の順は `sortExplorerFiles` だけが決める。`sortInodes` は消した。
  - SSE が `end` の前に切れたら、受け取った分は使わず、JSON で全件を取り直す。JSON も失敗したときは、最初の読み込みなら届いた分を出し、静かな読み直しなら画面の一覧を残す。
  - 読むたびに番号を振る。古い読み込みの結果 (フォルダを移った後に届いた JSON など) は使わない。
  - フォルダが変わったときの空の一覧と読み込み中は、描画の中で直す。effect の中で状態を書かない (react-hooks の規則)。
- `useFileOperations` は操作 (作成・削除・ダウンロード・名前の変更・移動・コピー) だけを持つ。読み込みと、`setFiles`・`setLoading` の引数を外した。
- `useLiveInodeSync` は `setFiles` の代わりに、一覧の `upsert`・`remove` を受ける。
- `FileExplorer.tsx` の再読み込み (イベントの流れが戻った・貼り付けた・ページに戻った・変換が保存した) は、どれも `listing.reload` を呼ぶ。

## 確かめたこと

- tsc・eslint (変えたファイルにエラーと新しい警告なし) が通った。
- 画面の台本 (e2e):
  - エクスプローラの台本に `partial-stream` を足した。一覧の SSE が 2 行で切れても、5 行のフォルダが 5 行出る。HEAD のビルドでは落ち (2 行のまま)、この版で通った。
  - この版でエクスプローラの台本 16 件が全部通った。
- 画面の比較: HEAD とこの版で、エクスプローラと共有フォルダの 17 場面を撮って比べた。差は 0 だった。
