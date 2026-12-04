# エクスプローラーと写真の直し — Issue #22・#24-6・#24-7・#20 (2026-12-04)

方針は `github-issues-19-30-2026-12-04.md` (plan)、事実は同じ名前の research。試験は足していない (利用者の指示 12-04)。
確かめたのは、型の検査 (`tsc`)・`cargo check -p fs`・エクスプローラーと写真と locales の既存の試験。

## #22 フォルダの復元と一覧の SSE

- `useFolderNavigation.ts`
  - `pending` を足した。`?dir=` か `?file=` 付きで開いたページは pending で始まる。`show` か `navigate` で終わる。
  - `hold()` を足した。戻る・進むの復元が、どのフォルダを見せるか決まるまで一覧を止める。
- `useDirectoryListing.ts`
  - `null` を受ける (何も読まず、空で読み込み中)。
  - 行を描く `show` にも、古い読み取りを捨てる番号の確かめを付けた。
- `FileExplorer.tsx`: `useDirectoryListing(navigation.pending ? null : currentIno)`。
  これで、復元が URL を解く間に根の一覧 (Samples だけ) が出ない。前は「URL は Samples、中身は根」に見えた。
- `useExplorerUrlSync.ts`
  - 復元は、解いたフォルダをすぐ見せる。パンくずは知っている名前で出し、祖先を順に読み終えたら全部に替える。
  - 前は祖先を全部読み終えるまで、前のフォルダが残っていた。ファイルの復元も同じにした。
- `api/files/listing.rs`: 一覧の SSE に `X-Accel-Buffering: no` を付けた。nginx の後ろで、行がまとめて届いていた。
- 初回の「Loading...」(画面の JS の塊を読む時間) は、今回は直していない。

## #24-6 存在しないフォルダの URL

- `useExplorerUrlSync.ts`: 見つからない・フォルダでないときは、根を見せて `onRestoreFailed('dir' | 'file')` を呼ぶ。
- `FileExplorer.tsx`・`FileExplorer.module.css`
  - 一覧の上に「URL のフォルダ (ファイル) が見つかりません。最上位を表示しています。」を出す (`role="alert"`、閉じるボタン付き)。
  - ほかのフォルダへ移ると消える。
- `locales/{ja,en}/translation.json`: `explorer.folderNotFound`・`explorer.fileNotFound`。

## #24-7 「ファイル構造を読み込み中... / Qdrant インデックス作成中...」が消えない

- `useSidebarFileDetails.ts`
  - 読み取りの返事を、パネルが手放していたので捨てたとき (ダブルクリックの 1 回目) は、その uuid を覚えるようにした。
    同じファイルがまた選ばれたら、読み直す。前は鍵が変わらないので effect が読み直さず、読み込み中のまま残った。
  - 要約の読み取りに 30 秒の上限を付けた。
- `api/ai.rs`: 点の無いファイルの `summary_status` を分けた。前は全部 `none` だった。
  - 今の中身が索引済み (`ok`・`partial`) なら `not_indexed`。
  - 失敗なら `failed`。
  - まだなら `none` (今までどおり)。
- `useSidebarFileDetails.ts`・`aiIndexTypes.ts`
  - `failed` は「索引の失敗」、`not_indexed` は「要約なし」と出し、待たない。
  - 前は `queued` として、来ない知らせを待ち続けた。

## #20 写真ページの検索

- `search/photos.rs`
  - AI-Router に頼む 2 つの検索 (CLIP・本文の埋め込み) を 8 秒で打ち切る (`within_router_limit`)。打ち切ったものは、失敗と同じく `degraded` にする。
  - 前はクライアントの上限 (600 秒) しか無かった。AI-Router が遅い・502 だと、手元の語の一致 (ファイル名を含む) の答えまで待たされた。
- `PhotoFilterBar.tsx`・`PhotoFilterBar.module.css`
  - 入力欄の右に検索ボタンを置いた。
  - ボタンと Enter は、打ちかけの語をすぐ渡す。同じ語なら読み直す (`onSearchAgain` → `gallery.reload()`)。
  - 前は、確定したあとの Enter が何もせず、失敗・停止した検索をやり直す手が無かった。
- `PhotoGalleryView.tsx`・`PhotoGalleryView.module.css`
  - 絞り込みがあるとき、一覧の上に「検索中…」(古いタイルが残っている間も) か「N 件」「N 件以上」を出す。
  - 0 件なら「条件に合う写真はありません」を出す。
  - 本文の意味検索が落ちた回 (`degraded` の `text`) も言う。
- `locales/{ja,en}/translation.json`: `photos.search.{submit,searching,resultCount,resultCountMore,noMatches,degradedText}`。
- demo のキャプションの失敗 (11-16〜17 の 502) は、AI-Router の側の当時の状態。今回はやり直しの操作を足していない。
