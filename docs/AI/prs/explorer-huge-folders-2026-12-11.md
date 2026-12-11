# エクスプローラーの大きなフォルダを速く・欠けなく (Issue #37、2026-12-11)

調査は research `explorer-huge-folders-2026-12-11.md`、方針は plan `explorer-huge-folders-2026-12-11.md`
(前の残り `github-issues-19-30-remaining-2026-12-04.md` の R2 もこれで済んだ)。

## 変えたもの

### サーバー

- **一覧の SSE** (`api/files/listing.rs` `get_children_stream`): 行を全部送ってから `listed`、そのあとフォルダの大きさを
  `sizes` (`{"<ino>": バイト数}`、100 ずつ) で送り、最後に `end`。行のフォルダの `size` は 0。数えは 1 束ずつ
  `spawn_blocking` の中で、相手が切れるとそこで止まる。ゴーストのフォルダ (SR-53) には送らない。`KeepAlive` を付けた。
- **子の読み込み** (`visible_children`): 読み込みと見えるかどうかの絞り込みを `spawn_blocking` の中へ。JSON の `get_children`
  も頁の形作りと大きさの数えを `spawn_blocking` の中で行う (`shape_with_sizes`、ゴーストのフォルダは数えない)。
- **見えるかどうか** (`fsops/policy.rs` `Policy::visible_among`・`services/access.rs`・`storage/tree/visibility.rs`
  `visible_via_descendants`): 直接読めない子のフォルダを、`inode_visibility` に 500 ずつ 1 本で聞く。失敗すると見せない。
- **フォルダの大きさ** (`storage/tree/sizes.rs`): `IN (...)` を 500 ずつに分けた (1 束に 1 つの読み取りの接続)。
  32766 を超えると「too many SQL variables」で、全部 0 になっていた。
- **大きさの覚え** (`api/files/size.rs`): 数えに失敗したら 0 を覚えず、ログに出して外す。`shape_for_viewer` (大きさを数えずに
  形を作り、数えるべきフォルダかを返す) を分け、`inode_for_viewer` はそれに大きさを足すだけにした。

### 画面

- **`useDirectoryListing`**: `listed` で行を出して読み込み中を終え、`sizes` をこまごとにまとめて行へ入れ、`end` で閉じる。
  `sizesPending` (大きさがまだ来るか) を返す。そっと読み直すときは、来るまで今のフォルダの大きさを残す (「…」は最初の読み込みだけ)。`listed` の後に
  切れたら行はそのまま、前に切れたら JSON を 5,000 ずつ `X-Has-More` が偽になるまで読む (前は 1 回で 1 万まで)。
  2,000 行を超えて流れてくる間は 0.3 秒ごとに見せる。`upsert` と `remove` は 1 束を 1 回の写しで (`upsert(inodes[])`・
  `remove(Set)`)。
- **`useLiveInodeSync`**: 知らせ 1 束の消えた行も変わった行も 1 回で入れる。変わった行が 50 を超えたら、フォルダを
  そっと読み直す。
- **`useExplorerView`**: 並べ替え (`orderExplorerFiles`) と検索の絞り込み (`matchingSearch`) を分け、検索は
  `useDeferredValue`。`sortExplorerFiles` は両方をつなぐだけ (試験の約束はそのまま)。
- **`windowing.ts`・`useRowWindow.ts`**: 測る前 (`pending`) は最初の 200 行 (`ensureIndex` があればその周り) だけ描く。
  `useRowMetrics` は初めと行が少ない間を `PENDING` にし、測りに失敗した (スクロールの要素が無い・高さ 0) ときは
  これまでどおり全部描く。
- **`FileList`・`FileGrid`**: 200 行以上のフォルダでは行を AnimatePresence の外に置き、入る動きも出る動きも付けない
  (格子の札も入る動きなし)。大きさを待つ間、0 のフォルダは「…」。
- **`fileNavigator`**: 格子の矢印は `gridNavigationTarget` (番号と列の数、列は `gridColumnCount`、0 なら 1 つずつ)。
  `findFileElement` は `[data-file-id="…"]` の 1 つの選択子。
- **`FileExplorer`**: `sizesPending` を一覧と格子へ渡す。

### 試験

- `storage/tree/tests.rs` `recursive_sizes_answer_more_folders_than_one_statement_takes` (40,001 の番号、直す前は落ちた)。
- `api/files/tests/folder_size_viewer_tests.rs` `the_listing_stream_sends_the_rows_before_the_folder_sizes`
  (行 → `listed` → `sizes` → `end`、行のフォルダは 0、ゴーストに大きさなし、`visible_among` が 1 件ずつの
  `check_visible` と同じ)。
- `useDirectoryListing.test.tsx` (`listed` と `sizes`・`listed` の後に切れる・JSON を頁で最後まで・束の `upsert`/`remove`)、
  `gridNavigationTarget.test.ts`、`windowing.test.ts` の「測る前」。

## 確かめたこと

- `cargo test -p fs --lib -- recursive_size folder_size_viewer children_paging shaping_an_inode`: 7 件通った。
  新しい `recursive_sizes_answer_more_folders_than_one_statement_takes` は、直す前に「too many SQL variables」で落ちた。
- `cargo check -p fs --tests`: 変えたファイルに警告なし。
- vitest `src/components/FileExplorer`: 209 ファイルのうち落ちたのは `voxParser`・`kicadPcbLayers` の時間の 2 件だけで、
  単独で流すと通る (負荷)。`utils` と `Components` は 17 ファイル 134 件が通った。
- `tsc -p tsconfig.app.json --noEmit` はきれい。変えたファイルの ESLint は、前からある `any` の警告だけ。
- `src/__tests__` の番人のうち `cssModules` の 3 件 (`RemoveBackgroundAction.tsx`・`FileExplorer.module.css`・
  `PhotoFilterBar.module.css`) は前から落ちているもので、この変更のファイルではない。`modalDialogs`・`breakpoints`・
  `cssLayers` は負荷の時間切れで、時間を延ばすと通った。

## 残り

- dev の画面で大きなフォルダ (1 万〜10 万) を開いて目で確かめる (利用者の操作、plan の段 10)。
- 外の回線での初回の読み込みの計測 (`github-issues-19-30-remaining-2026-12-04.md` の R1) はそのまま。

## 追い: そっと読み直す道 (同じ日)

最初のコミットの見直しで見つけた、そっと読み直す (タブに戻る・知らせの束が多い) ときの 3 つと、選んだフォルダの大きさ。

- **「…」は最初の読み込みだけ** (`useDirectoryListing`): そっと読み直すときに `sizesPending` を立てていたので、大きさが本当に 0 の
  フォルダが、タブに戻るたびに数え終わるまで「…」になった。立てない。今の大きさは来るまで残し、新しいフォルダは 0 のまま。
- **読み直しは行が出るのを待つ**: 行がまだ出ていない読み込みの間にそっと読み直しを頼まれると、その読み込みを切って最初から
  読んでいた。知らせの束が 50 を超えると 300 ms ごとに頼むので、大きなフォルダは画面に届かず、最初の読み込みが切られると
  読み込み中のまま残った。いまは頼まれたことだけ覚え、行が出たら 1 回だけ読み直す。行が出たら (どの道でも) 読み込み中を終える。
- **選んだフォルダの大きさ** (`FileExplorer`): 大きさは行の後から来るので、その前に選んだフォルダは詳細に 0 B と出たままだった。
  行の大きさが変わったら、選んでいるフォルダにも入れる (レンダー中の補正、`withSizes` は変わらなければ同じ配列)。
- **一覧の SSE の行の形作り** も `spawn_blocking` の中へ (10 万の写しを作業スレッドでしない)。
- 試験: `useDirectoryListing.test.tsx` に、そっと読み直しても大きさが残る・読み込み中の読み直しは行が出てから 1 回。

確かめたこと: vitest `src/components/FileExplorer/utils`・`Components` 17 ファイル 136 件、`focusVisible`・`unusedExports`、
`cargo test -p fs --lib -- api::files:: storage::tree:: fsops:: services::access` 137 件 (形作りを移す前)、
形作りを移した後の `api::files::`、`tsc`、ESLint。

