# エクスプローラーで項目の多いフォルダが遅い・出ない・重い (Issue #37、2026-12-11)

Issue #37「膨大な項目数の場合に表示が遅かったり表示されない、動作が重くなるなどむずかしくなってる」の調査。
方針は plan `explorer-huge-folders-2026-12-11.md`。前の調査の残り `github-issues-19-30-remaining-2026-12-04.md` の R2
(行を先に送り、フォルダの大きさは後から) と同じ根の話を含む。

ここに書くのは事実だけ (直し方は plan)。

## サーバー (`apps/backend-rs/src`)

### 一覧の SSE は、最初の行の前にフォルダ全部の大きさを数える

- `api/files/listing.rs` `get_children_stream` は、`Sse` を返す前に次をこの順に済ませていた。
  1. `reconcile_before_listing_async` (外部の場所と突き合わせる。これは `spawn_blocking` の中)。
  2. `resolve_visible_children`: 子を全部読む (`get_children_metadata`) → 子ごとに `check_visible`。
  3. 子のフォルダ全部の `recursive_sizes` (`storage/tree/sizes.rs` の再帰 CTE 1 本)。根の一覧では木の全体を歩く。
- 2 と 3 は tokio の作業スレッドの上でそのまま走る (`spawn_blocking` でない)。その間、同じスレッドの他の要求も待つ。
- 3 が終わるまで、利用者には行が 1 つも届かない。大きな木の根を開くと、一覧は空のまま。
- 2 の `check_visible` は管理者でない利用者の場合、自分で読めないフォルダごとに
  `Policy::may_see` → `TreeStore::is_visible_via_descendants` (`storage/tree/visibility.rs`) の SQL を 1 本ずつ投げる。
  1 万のフォルダなら 1 万本になる。
- JSON の `get_children` も同じ 2・3 を作業スレッドの上で行う (頁の中のフォルダだけ)。

### 大きさの覚えは 5 秒、数えた後の行は 1 行ずつ数え直す

- `api/files/size.rs` の `DIR_SIZE_TTL` は 5 秒。`inode_for_viewer` → `inode_for_response` は、フォルダの行ごとに
  `recursive_sizes(&[id])` を呼び、覚えが無ければ CTE を 1 本投げる。
- 3 のまとめた数えが済んでから行を流し終えるまでに 5 秒を超えると、残りのフォルダは 1 行ずつ CTE で数え直される。

### 32766 を超えるフォルダの大きさがまとめて 0 になる (確かめた)

- `TreeStore::recursive_sizes_filtered` (`storage/tree/sizes.rs`) は、求めたフォルダの番号を全部 1 本の `IN (...)` に
  入れていた。`load_inodes` のような `BULK_CHUNK` (500) の分け方が無い。
- 入れている SQLite (`libsqlite3-sys` 0.40.0 の bundled) の `SQLITE_MAX_VARIABLE_NUMBER` は既定の 32766
  (`sqlite3.c` の `# define SQLITE_MAX_VARIABLE_NUMBER 32766`、ビルドで上書きしていない)。管理者でない場合は
  `push_reads` の引数が足される。
- 番号を 40,001 並べた試験 (`recursive_sizes_answer_more_folders_than_one_statement_takes`) は、直す前に
  `SqlInputError { … msg: "too many SQL variables" … }` で落ちた。
- `size.rs` の `recursive_sizes` はこの誤りを `.unwrap_or_default()` で空の表にし、求めたフォルダ全部を 0 として
  5 秒覚えていた。画面にはエラーの代わりに「0 B」が出る。

## 画面 (`apps/frontend-web/src/components/FileExplorer`)

### JSON の読み直しは 1 万で切れる (確かめた)

- `utils/useDirectoryListing.ts` は、SSE が `end` の前に切れると `GET metadata/:ino/children` を 1 回だけ呼んでいた
  (`offset`・`limit` 無し)。
- サーバーの既定の上限は `DEFAULT_CHILDREN_LIMIT = 10_000` (`listing.rs`)。続きは `X-Has-More`・`X-Next-Offset` で言うが、
  この呼び出しは見ていない。1 万を超えるフォルダは黙って途中までになる。
- 同じ API を頁ごとに読む正しい形は `components/common/PathPickerModal.tsx` の `fetchChildren` にある (5,000 ずつ)。

### 測る前の 1 こまは全部の行を描く

- `utils/useRowWindow.ts` の初めの値 `UNMEASURED` (行の高さ 0) のとき、`utils/windowing.ts` の `computeWindow` は
  「測れていないなら全部描く」決まりで全部の行を返す。
- この 1 こまは次のたびに来る: FileList・FileGrid が新しく付いたとき、一覧と格子を切り替えたとき、流れてくる行が
  `WINDOWING_MIN_ITEMS` (200) を超えた最初のこま (`enabled` が偽の間は `UNMEASURED` に戻すため)、JSON の読み直しが
  終わったとき。10 万行のフォルダなら 10 万の行 (それぞれ framer-motion の節) をいったん付ける。

### 窓で出し入れする行が、毎回動きを付けて出入りする

- `Components/FileList.tsx` の行 (`FileListRow`) は `motion.div` で、`initial`・`animate`・`exit` を持ち、
  `AnimatePresence mode="popLayout"` の中にある。窓が動くたびに外れた行は `exit` の動きのあいだ残され、popLayout が
  1 行ずつ位置を測る。入る行はふわっと出る。
- `Components/FileGrid.tsx` の札 (`FileGridCard`) も、付くたびに `scale` の動きで出る。

### 流れてくる間、こまごとに全部を並べ替える

- `useDirectoryListing` は、最初の読み込みで行が届くたび、こまごとに `setFiles([...received])` で全部を写す。
- `utils/useExplorerView.ts` の `sortExplorerFiles` は `files` が変わるたびに、検索の絞り込みと並べ替えを全部やり直す。
  10 万行が数秒かけて届くと、その間ずっと、こまごとに 10 万行を並べ替える。
- 検索の欄も、1 文字ごとに絞り込みと並べ替えを全部やり直す (`useDeferredValue` 無し)。

### ライブの知らせは 1 件ずつ O(n)、1 件ずつ GET

- `useDirectoryListing` の `upsert`・`remove` は 1 件ごとに全部の行を `filter` する。
- `utils/useLiveInodeSync.ts` は、知らせ 1 束の中の変わった行ごとに `GET metadata/:ino` を 1 本ずつ投げ、
  1 件ずつ `upsert` する。開いているフォルダへ千のファイルを写すと、千の要求と千回の全行の写しになる。

### 格子の矢印キーは、押すたびに全部の札を探す

- `utils/fileNavigator.ts` の `findFileElement` は `querySelectorAll('[data-file-id]')` を全部なめる。
- 格子の `getGridNavigationTarget` は、全部のファイルについて `findFileElement` と `getBoundingClientRect` を呼ぶ。
  1 回のキーで (ファイルの数) × (描いている札の数) になる。
- 窓で外れた札は DOM に無いので、位置で探す形では窓の外へは動けない (今は窓のへり 4 行の余りと `ensureIndex` で隠れている)。

## ほかの使い手

- `metadata/:ino/children/events` を使うのは `useDirectoryListing` だけ (モバイルのアプリにも無い)。
- `metadata/:ino/children` の JSON は `PathPickerModal` (頁ごとに読む)・`Viewers/Common/fileUrls.ts` (URL を作るだけ) も使う。
