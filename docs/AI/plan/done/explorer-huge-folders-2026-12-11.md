# エクスプローラーの大きなフォルダを速く・欠けなく (Issue #37、2026-12-11)

調査は research `explorer-huge-folders-2026-12-11.md`。一覧の SSE で行を先に送る段は、前の残り
`github-issues-19-30-remaining-2026-12-04.md` の R2 と同じもので、そちらの表でも ✅ にした (R1 の外の回線での計測は
そちらに残る)。修正の中身は prs `explorer-huge-folders-2026-12-11.md`。

## 方針

- **行を先に、大きさは後に。** フォルダの大きさ (部分木の合計) は数えるのに時間がかかる。行を全部送ってから `listed`、
  そのあとフォルダの大きさを `sizes` の知らせで (100 ずつ) 送り、最後に `end`。数えるのは `spawn_blocking` の中で 1 束ずつ、
  相手が切れたらそこで止まる。行のフォルダの `size` は、大きさが来るまで 0。ゴーストのフォルダ (下にあるものだけで
  見えるもの、SR-53) には送らない。keep-alive を付ける。
- **読めないものは 0 にしない。** 大きさの数えは 500 ずつに分ける。数えに失敗したら 0 を覚えず、ログに出して外す。
- **見えるかどうかはまとめて聞く。** 子のフォルダのうち直接読めないものを、`inode_visibility` に 500 ずつ 1 本で聞く
  (`Policy::visible_among`)。失敗したら見せない (`may_see` と同じ)。読み込みと絞り込みは `spawn_blocking` の中。
- **画面は行を先に見せ、大きさを後から入れる。** `listed` で読み込み中を終え、`sizes` をこまごとにまとめて行に入れる。
  大きさを待つ間、0 のフォルダは「…」。そっと読み直す (タブに戻った) ときは、来るまで今の大きさを残す。
- **JSON の読み直しは最後まで頁で読む。** 5,000 ずつ、`X-Has-More` が偽になるまで。
- **測る前の 1 こまは 200 行まで。** 測りが来る (`pending`) ときだけ。測りに失敗したら全部描く決まりはそのまま。
- **窓で出し入れする大きなフォルダでは動きを止める。** 行は AnimatePresence の外、入る動きなし。
- **並べ替えと絞り込みを分ける。** 検索は `useDeferredValue`、1 文字で並べ替え直さない。2,000 行を超えて流れてくる間は
  0.3 秒ごとに見せる。
- **ライブの知らせは 1 束を 1 回で。** 消えた行も変わった行も 1 回の写しで入れる。変わった行が 50 を超えたら、1 件ずつ
  GET せずにフォルダをそっと読み直す。
- **格子の矢印は番号と列の数で。** 列の数は格子の `grid-template-columns` から。

## 段

| # | 段 | 状態 |
| --- | --- | --- |
| 1 | 大きさの数えを 500 ずつに分ける・数えの失敗を 0 として覚えない (`storage/tree/sizes.rs`・`api/files/size.rs`) | ✅ |
| 2 | 子の見えるかどうかをまとめて聞く (`visible_among`・`visible_via_descendants`) | ✅ |
| 3 | 一覧の SSE: 行 → `listed` → `sizes` → `end`、数えは `spawn_blocking`、keep-alive。JSON も作業スレッドから外す | ✅ |
| 4 | `useDirectoryListing`: `listed`・`sizes`・`end` を読む、`sizesPending`、JSON の読み直しを頁で最後まで | ✅ |
| 5 | `computeWindow` の `pending` (測る前は 200 行まで)・`useRowMetrics` の `PENDING` | ✅ |
| 6 | FileList・FileGrid: 大きなフォルダで動きを止める・大きさを待つフォルダは「…」 | ✅ |
| 7 | `useExplorerView`: 並べ替えと絞り込みを分け、検索を遅らせる・流れてくる間の見せ方を間引く | ✅ |
| 8 | `useLiveInodeSync`: 1 束を 1 回で・50 を超えたら読み直す | ✅ |
| 9 | `fileNavigator`: 格子の矢印を番号と列の数で・`findFileElement` を 1 つの選択子で | ✅ |
| 10 | dev の画面で、大きなフォルダ (1 万〜10 万) を開いて目で確かめる | user-actions へ移す (coordinator) |

## 確かめること

- `cargo test -p fs --lib`: `recursive_size*`・`folder_size_viewer*` (行が大きさより先・ゴーストに大きさなし・まとめた見え方が
  1 件ずつと同じ)・`children_paging*`・`shaping_an_inode*`。
- vitest: `src/components/FileExplorer` (新しい `useDirectoryListing.test.tsx`・`gridNavigationTarget.test.ts`・
  `windowing.test.ts` の `pending`)。
- `tsc -p tsconfig.app.json --noEmit`・変えたファイルの ESLint。
