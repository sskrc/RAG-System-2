# 1 つのファイルの道を、所有者と共有の訪問者で同じハンドラにした (段 H6a、2026-10-17)

方針: [architecture-review-2026-10-16.md](../plan/open/architecture-review-2026-10-16.md) の段 H6 (AR-24 の一部)。

共有の訪問者がファイルを読む道は、所有者の道とは別に、共有の公開ルーターに 11 本あった。中身・サムネイル・rich metadata・OCR・文字起こし・アーカイブの一覧と取り出し・SQLite の表と中身・ROM の判定・基本のメタデータである。どれも次の形だった:

- ファイルを `?uuid=` (または `subpath`) で名指す
- 共有の範囲を確かめる
- 作者の身元を作って、所有者のハンドラを呼ぶ

URL の形も 2 通りあった。所有者は `files/:uuid/<sub>`、共有は `shares/:token/<sub>?uuid=` である。フロントのビューアの URL の組み立ては、関数ごとに `if (shareToken)` で分かれていた。

## 変えたこと

- `api::file_access::FileAccess` (抽出子): ルートの `:uuid` を解決し、読めるかを確かめる。
  - ルートに `:token` が無ければ、所有者の側。呼び手 (`AuthUid`) に見えるファイルだけを通す。
  - `:token` があれば、共有の訪問者。開いていて Cookie で解錠された共有の中のファイルだけを通し、作者の可視性で読む。
  作るのは抽出子と `for_owner` (確かめてから作る) だけで、持っていれば確かめが済んでいる。前の `VisibleInode` は所有者の側だけの同じ役で、置き換えた。
- `api::file_routes(prefix, owner)`: 1 つのファイルの道を 1 か所に書く。
  - 道: `files/:uuid`・`/relative`・`/:filename`・`/thumbnail`・`/metadata/rich`・`/metadata/ocr`・`/transcript`・`/archive/contents`・`/archive/extract`・`/rom/detect`・`/sqlite/tables`・`/sqlite/tables/:table/content`
  - 載せる所: `/api/fs` (利用者のルーター) と `/api/v1/public/shares/:token` (共有の公開ルーター。キャッシュ・クロスサイト・重い読み出しの層はそのまま効く)
  - 所有者の側には、中身の保存 (PUT) を足す
- ハンドラは `FileAccess` を受ける形にした: 中身・相対参照 (共有では共有の中を歩く `resolve_shared_relative`)・サムネイル (応答は `serve_ranged`)・rich metadata・OCR・アーカイブ・ROM・SQLite・文字起こし。文字起こしは `files/:uuid/transcript` に移した (所有者の `ai/transcript/:uuid` は消した)。共有では、共有の中のパスを名乗る。
- 消したもの:
  - 共有の写しのハンドラ 10 本と、共有の基本のメタデータの道 (フロントが使っていなかった)
  - `PublicShareTarget`・`resolve_public_share_target`・`SharePathKey` (`path` と `subpath` の使い分け)
  - 所有者の `archive/list` (`archive/contents` の別名)
  共有のフォルダの一覧は `content` から `children` にした。ファイルを名指すと 400 で、ファイルは自分の道で読む。
- フロント:
  - `lib/api/paths.ts` に `fileRoot`・`filePath` (`api.file`) と `photosRoot` を足した。
  - ビューアの URL (`fileUrls.ts`)・プレビューの URL (`previewEndpoint.ts`)・共有のページ (`SharedView.tsx`)・オーバーレイの写真の 2 つの URL は、根だけを分けて同じ道を作る。
  - 契約の試験 (`apiRoutes.contract.test.ts`) は、`file_routes` の道と `api.file` の呼び出しも読む。

最初のコミットでは、共有の写真の応答 (`public_photo_asset_response`・場所の一覧) が、消した `content?uuid=`・`thumbnail?uuid=` の URL をまだ作っていた。次のコミットで、ファイルの道 (`files/<uuid>`・`files/<uuid>/thumbnail`) を作る `public_share_file_url` に直した。URL の形と、それがルーターの道であること (ハンドラが答え、fallback の 404 にならない) を見る試験を足した。

共有の写真の道・一覧・ダウンロードを同じハンドラにすること、フロントの写真の apiBase と共有の判定、ビューアの `shareSubPath` の受け渡しは、段 H6b に残した。

## 確かめたこと

- 試験:
  - 共有の文字起こしは共有の中のパスを名乗る (ルーター越し)
  - ハードリンクのあるファイルでも、共有の下の名前を名乗る
  - パスワード付きの共有の答えはキャッシュされない (新しい道も含めて)
  - 見えないファイルは `FileAccess` で 404
  - 相対参照の試験
  - フロントの URL の試験 (所有者と共有で同じ形、根だけが違う)
  全体の試験 (Rust 1514 件、フロント 1819 件)・clippy・tsc・eslint が通った。
- dev: フォルダを共有して確かめた。
  - `children` は 1 件
  - `files/<uuid>` で中身が返った
  - `metadata/rich` は 204、`transcript` は 200
  - 共有の外のファイルは 404
  - `relative?path=a.txt` は 200、`../b.txt` は 404
  - 古い `content?uuid=`・`thumbnail?uuid=` は 404
  - 所有者の側の中身と文字起こしは変わらなかった
  - ファイルの共有の `children` は 400 で、ファイルの道では中身が返った
